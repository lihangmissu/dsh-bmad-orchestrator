# /// script
# requires-python = ">=3.11"
# dependencies = ["pyyaml>=6.0.2,<7"]
# ///
"""Print the orchestration fields of one bmad-build-auto plan's frontmatter as JSON.

The plan's `deferred:` items use YAML block scalars, so the frontmatter is read
with a real YAML parser (the same pyyaml tickets.py depends on), never by regex.
"""
import json
import sys

import yaml

FIELDS = ("status", "review", "lenses_ran", "followup_review_recommended", "deferred", "blocked_reason", "warnings")


def main() -> int:
    try:
        with open(sys.argv[1], encoding="utf-8") as handle:
            text = handle.read()
    except OSError as error:
        print(json.dumps({"ok": False, "error": f"cannot read plan: {error}"}, ensure_ascii=False))
        return 0
    text = text.lstrip("\ufeff")
    if not text.startswith("---"):
        print(json.dumps({"ok": False, "error": "plan has no frontmatter"}, ensure_ascii=False))
        return 0
    end = text.find("\n---", 3)
    if end < 0:
        print(json.dumps({"ok": False, "error": "plan frontmatter is not closed"}, ensure_ascii=False))
        return 0
    try:
        data = yaml.safe_load(text[3:end]) or {}
    except yaml.YAMLError as error:
        print(json.dumps({"ok": False, "error": f"plan frontmatter is not valid YAML: {error}"}, ensure_ascii=False))
        return 0
    if not isinstance(data, dict):
        print(json.dumps({"ok": False, "error": "plan frontmatter is not a mapping"}, ensure_ascii=False))
        return 0
    fields = {key: data.get(key) for key in FIELDS}
    print(json.dumps({"ok": True, "fields": fields}, ensure_ascii=False, default=str))
    return 0


if __name__ == "__main__":
    # JSON goes out as UTF-8 whatever the console code page is, as BMAD's own scripts do.
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors=getattr(stream, "errors", None) or "strict")
    sys.exit(main())
