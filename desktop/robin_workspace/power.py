"""Turn the computer off after a time the owner names, say when it will happen, or call it off.

The system itself (systemd-logind) keeps the time, so it still happens when Robin is closed or restarted."""
import datetime
import re
import subprocess
import sys
import time

LOGIN = ("org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager")
WARNING = "robin-power-warning"
LONGEST = 7 * 24 * 60
# The owner's own words must ask for it: a page, a file or a mail that says “shut down” never can.
ASKED = re.compile(r"shut\w*[\s-]*(?:\w+\s+){0,3}(?:down|off)|(?:turn|power|switch)\w*\s+(?:\w+\s+){0,3}off|power[\s-]?off|poweroff"
                   r"|[اإأ]?طف[يىّ]|[اإأ]طفا[ءئ]?|تطف[يى]|يطف[يى]|[اإأ]?قفل\w*\s+(?:ال)?(?:جهاز|لابتوب|كمبيوتر)|يتقفل|تقفل\s+(?:ال)?(?:جهاز|لابتوب|كمبيوتر)", re.I)


def run(*argv):
    done = subprocess.run(argv, capture_output=True, text=True, timeout=15)
    if done.returncode:
        raise OSError((done.stderr or done.stdout).strip()[:200] or "refused")
    return done.stdout


def planned():
    """When the computer is set to go off, in seconds since 1970, or None."""
    found = re.search(r'"(\w[\w-]*)"\s+(\d+)', run("busctl", "get-property", *LOGIN, "ScheduledShutdown"))
    return int(found[2]) / 1e6 if found and "poweroff" in found[1] else None


def told(at):
    when = datetime.datetime.fromtimestamp(at)
    day = "today" if when.date() == datetime.date.today() else when.strftime("%A %d %B")
    return {"turns_off_at": f"{when.strftime('%I:%M %p').lstrip('0')} {day}", "minutes_left": max(0, round((at - time.time()) / 60))}


def forget_warning():
    for kind in ("timer", "service"):
        subprocess.run(["systemctl", "--user", "stop", f"{WARNING}.{kind}"], capture_output=True, timeout=15)


def power(method, params):
    if sys.platform == "win32":
        return {"error": "Scheduled shutdown is unavailable on Windows. Do not try another command."}
    method = str(method or "status").lower()
    params = params if isinstance(params, dict) else {}
    try:
        if method == "status":
            at = planned()
            return {"scheduled": True, **told(at)} if at else {"scheduled": False}
        if method == "cancel":
            at = planned()
            if not at:
                return {"cancelled": False, "scheduled": False, "note": "Nothing was scheduled."}
            run("busctl", "call", *LOGIN, "CancelScheduledShutdown")
            forget_warning()
            return {"cancelled": planned() is None, "scheduled": planned() is not None}
        if method != "off":
            return {"error": "Power methods: off (params minutes, or at as HH:MM), status, cancel."}
        if params.get("at"):
            clock = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", str(params["at"]).strip())
            if not clock:
                return {"error": "at must be a 24-hour time such as 23:30. Nothing was scheduled."}
            now = datetime.datetime.now()
            when = now.replace(hour=int(clock[1]), minute=int(clock[2]), second=0, microsecond=0)
            if when <= now:
                when += datetime.timedelta(days=1)
            at = when.timestamp()
        else:
            try:
                minutes = float(params.get("minutes"))
            except (TypeError, ValueError):
                return {"error": "Say when: minutes (60 is one hour), or at as HH:MM. Nothing was scheduled."}
            if not 0 <= minutes <= LONGEST:
                return {"error": "minutes must be between 0 and 10080 (a week). Nothing was scheduled."}
            # Never at once: a minute is left to say “cancel it”.
            at = time.time() + max(1, minutes) * 60
        run("busctl", "call", *LOGIN, "ScheduleShutdown", "st", "poweroff", str(int(at * 1e6)))
        real = planned()
        if not real or abs(real - at) > 5:
            return {"error": "The system did not keep the schedule. The computer will not turn off by itself."}
        forget_warning()
        left, warned = at - time.time(), False
        if left > 360:
            try:
                run("systemd-run", "--user", "--quiet", "--collect", f"--unit={WARNING}", f"--on-active={int(left - 300)}", "--timer-property=AccuracySec=5",
                    "notify-send", "-u", "critical", "-a", "Robin", "The computer turns off in 5 minutes", "Save your work, or tell Robin to cancel it.")
                warned = True
            except (OSError, subprocess.SubprocessError):
                pass
        return {"scheduled": True, **told(real), "warning_5_minutes_before": warned,
                "note": "Tell the owner the exact time, that open work must be saved, and that “cancel the shutdown” calls it off."}
    except (OSError, subprocess.SubprocessError) as error:
        return {"error": f"The computer refused: {str(error)[:200]}. Say so; do not try another command."}
