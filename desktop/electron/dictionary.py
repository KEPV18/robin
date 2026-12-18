"""The owner's own names and terms, used while turning speech into text.

Matching follows Cindy's voice-input-core (asrHints.ts, dictionaryFuzzyMatch.ts): saved words go
to the recognizer as hints, known mishearings are replaced, and long words may differ slightly.
Copyright 2026 XD Inc., Apache License 2.0. See NOTICE.
"""
import json
import os
import re
from pathlib import Path

MAX_TERMS, MAX_HINTS, MAX_HINT_CHARS = 200, 40, 400


class Dictionary:
    def __init__(self, file):
        self.file = Path(file)
        self.stamp = None
        self.terms = []

    def read(self):
        try:
            stamp = os.stat(self.file).st_mtime_ns
        except OSError:
            self.stamp, self.terms = None, []
            return self.terms
        if stamp != self.stamp:
            try:
                rows = json.loads(self.file.read_text())['terms']
                self.terms = [(str(r['term']).strip(), [str(h).strip() for h in r.get('heard', []) if str(h).strip()])
                              for r in rows[-MAX_TERMS:] if str(r.get('term', '')).strip()]
                self.stamp = stamp
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                pass
        return self.terms

    def hints(self):
        chosen, size = [], 0
        for term, _ in reversed(self.read()):
            if len(chosen) == MAX_HINTS or size+len(term) > MAX_HINT_CHARS:
                break
            chosen.append(term)
            size += len(term)+2
        return ', '.join(chosen) or None

    def correct(self, text):
        terms = self.read()
        if not text or not terms:
            return text
        for term, heard in terms:
            for wrong in sorted([term, *heard], key=len, reverse=True):
                spaced = r'[\s.-]*'.join(map(re.escape, wrong)) if wrong.isupper() and len(wrong) < 6 else re.escape(wrong)
                text = re.sub(r'(?<!\w)'+spaced+r'(?!\w)', lambda _: term, text, flags=re.I)
        words = [w for term, _ in terms for w in term.split() if len(w) >= 6]

        def near(match):
            word = match[0]
            if len(word) < 5 or word.lower() in (w.lower() for w in words):
                return word
            for good in words:
                allowed = 2 if min(len(word), len(good)) >= 9 else 1
                if (max(len(word), len(good)) >= 6 and word[0].lower() == good[0].lower()
                        and word.lower() != good.lower()+'s' and distance(word.lower(), good.lower(), allowed) <= allowed):
                    return good
            return word
        return re.sub(r"[^\W\d_]+", near, text) if words else text


def distance(a, b, limit):
    if abs(len(a)-len(b)) > limit:
        return limit+1
    row = list(range(len(b)+1))
    for i, x in enumerate(a, 1):
        last, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            last, row[j] = row[j], min(row[j]+1, row[j-1]+1, last+(x != y))
    return row[-1]
