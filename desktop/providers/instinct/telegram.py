"""The Telegram side of the link: login, status, logout, ask. Talks to one bot and nothing else."""
import asyncio
import fcntl
import getpass
import json
import os
import sys
import time
from pathlib import Path

BOT = "instinct_telegram_bot"
QUIET = 4.0     # seconds without a new or edited message before the answer counts as finished
LIMIT = 3900    # Telegram allows 4096 UTF-16 units per message
os.umask(0o077)
home = Path(os.environ["ROBIN_AGENT_HOME"]) / "instinct"
account = home / "account.json"


def units(text):
    return len(text.encode("utf-16-le")) // 2


def chunks(text):
    out, rest = [], text
    while units(rest) > LIMIT:
        cut = LIMIT
        while units(rest[:cut]) > LIMIT:
            cut -= 200
        at = max(rest.rfind("\n", 0, cut), rest.rfind(" ", 0, cut))
        at = at if at > cut // 2 else cut
        out.append(rest[:at])
        rest = rest[at:].lstrip("\n")
    return [c for c in [*out, rest] if c.strip()]


def connect(saved):
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    return TelegramClient(StringSession(saved.get("session", "")), saved["api_id"], saved["api_hash"],
                          device_model="Robin", app_version="1.0", flood_sleep_threshold=20)


async def exchange(client, text, timeout, bot=BOT, quiet=QUIET):
    """Send, then wait until the bot has stopped writing, editing and typing."""
    from telethon import events
    peer = await client.get_input_entity(bot)
    changed, first = [0.0], asyncio.Event()

    async def touch(event):
        changed[0] = time.monotonic()
        first.set()

    async def typing(event):
        if getattr(event, "typing", False):
            changed[0] = time.monotonic()

    client.add_event_handler(touch, events.NewMessage(chats=peer, incoming=True))
    client.add_event_handler(touch, events.MessageEdited(chats=peer, incoming=True))
    client.add_event_handler(typing, events.UserUpdate(chats=peer))
    for part in chunks(text):
        # Plain text: a tool result must not turn into formatting, links or previews.
        sent = await client.send_message(peer, part, parse_mode=None, link_preview=False)
    deadline = time.monotonic() + timeout
    try:
        await asyncio.wait_for(first.wait(), timeout)
    except asyncio.TimeoutError:
        return {"error": "Instinct did not answer in time.", "status": 504}
    while time.monotonic() - changed[0] < quiet and time.monotonic() < deadline:
        await asyncio.sleep(.25)
    replies = [m async for m in client.iter_messages(peer, min_id=sent.id, reverse=True) if not m.out]
    answer = "\n\n".join(m.raw_text or "(attachment, see Telegram)" for m in replies).strip()
    # Telegram carries code blocks as formatting beside the text, not as characters in it.
    code = [{"language": getattr(e, "language", "") or "", "code": body} for m in replies
            for e, body in (m.get_entities_text() if getattr(m, "entities", None) else [])
            if type(e).__name__ == "MessageEntityPre"]
    return {"text": answer, **({"code": code} if code else {})} if answer else {"error": "Instinct sent an empty answer."}


async def ask(request):
    from telethon import errors
    try:
        saved = json.loads(account.read_text())
    except (OSError, ValueError):
        return {"error": "Instinct is not connected. Run robin-instinct login in a terminal.", "status": 401}
    with (home / "lock").open("w") as lock:
        await asyncio.to_thread(fcntl.flock, lock, fcntl.LOCK_EX)
        client = connect(saved)
        try:
            await client.connect()
            if not await client.is_user_authorized():
                return {"error": "The Telegram sign-in expired. Run robin-instinct login in a terminal.", "status": 401}
            return await exchange(client, request["text"], request.get("timeout", 300))
        except errors.FloodWaitError as exc:
            return {"error": f"429 Telegram asks to slow down. Retry in {exc.seconds} seconds.", "status": 429}
        except (OSError, errors.RPCError) as exc:
            return {"error": f"Telegram link failed ({type(exc).__name__})."}
        finally:
            await client.disconnect()


async def login():
    print("Connect Robin to Instinct through your own Telegram account.\n"
          "1. Open https://my.telegram.org, sign in, choose API development tools and create an app.\n"
          "2. Copy its api_id and api_hash here. They stay on this computer.\n")
    saved = {"api_id": int(input("api_id: ").strip()), "api_hash": getpass.getpass("api_hash (hidden): ").strip()}
    client = connect(saved)
    await client.start(phone=lambda: input("Phone with country code: ").strip(),
                       code_callback=lambda: getpass.getpass("Code from Telegram (hidden): ").strip(),
                       password=lambda: getpass.getpass("Two-step password (hidden): "))
    await client.get_input_entity(BOT)
    saved["session"] = client.session.save()
    home.mkdir(parents=True, exist_ok=True)
    temporary = account.with_suffix(".tmp")
    temporary.write_text(json.dumps(saved))
    temporary.replace(account)
    await client.disconnect()
    print("\n✓ Connected. In Robin choose Instinct · your Telegram account in the model panel.\n"
          "If you have never used the bot, open it in Telegram once and press Start.")


async def logout():
    if account.exists():
        client = connect(json.loads(account.read_text()))
        await client.connect()
        done = await client.log_out()
        account.unlink()
        print("Signed out." if done else "Removed here. Also end the Robin session in Telegram, Settings, Devices.")
    else:
        print("Not connected.")


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else "status"
    if command == "ask":
        print(json.dumps(asyncio.run(ask(json.load(sys.stdin)))))
    elif command == "login":
        asyncio.run(login())
    elif command == "logout":
        asyncio.run(logout())
    else:
        print("connected" if account.exists() else "not connected")
