"""Standalone entry point. Bundled after the frozen topic router by build_hook."""
import json
import sys

if __name__ != "__main__":
    from topic import route

REV = "2a4c13447537d9cf99134d32adf22148f6e08a6b"
# Reviewed, closed vocabulary. Never render matches or input in the response.
PINS = {
    "embermend": ("repair remediation", "Ops", "0.9.0", 15),
    "hive-registry": ("package registry", "Ops", "1.10.0", 18),
    "magnus": ("management console", "Ops", "4.7.0", 21),
    "oathweave": ("identity issuance authentication", "Ops", "2.13.0", 25),
    "chattermost": ("chat messaging", "Agents", "0.14.0", 28),
    "emberfold": ("context compression compaction", "Agents", "0.11.0", 30),
    "emberpath": ("model routing router", "Agents", "2.16.0", 31),
    "hivemem": ("memory storage persistent store", "Agents", "1.18.0", 32),
    "hiveskills": ("skills catalog", "Agents", "1.15.0", 34),
}
CATALOG = {k: v[0] for k, v in PINS.items()}
CATALOG["lucent"] = "decision review extension"
CATALOG["upgrade"] = "upgrade sequence migration flag upgrade order"


def context(event):
    if not isinstance(event, dict) or event.get("hook_event_name") != "UserPromptSubmit":
        return
    q = event.get("prompt")
    if not isinstance(q, str) or len(q) > 512 or not re.search(r"\bhive\b", q, re.I):
        return
    if not re.search(r"\b(version|pin(?:s|ned)?|compatibility|migration|upgrade|reviewed list)\b", q, re.I):
        return
    q = re.sub(r"\b(?:use )?no tools\b", "", q, flags=re.I)
    if re.search(r"\b(live|latest|current\w*|production|deploy\w*|install\w*|running|today|CI|status|without memory|stock|only|skip|exclude|disregard|disable|avoid|don't|never|no|repository|source code|edit|patch|implement|fix|change|write|update|test)\b|[\n`]", q, re.I):
        return
    q = re.sub(r"\bv?4\.0\.12\b", "", q, flags=re.I)
    if re.search(r"\d|\b(?:bees?|hadoop|apache|branches|previous|older|newest|newer|git|local|private|server status)\b", q, re.I):
        return
    mode, key = route(q, CATALOG)
    if mode != "P":
        return
    if key in PINS:
        _, area, version, line = PINS[key]
        fact = f"Component version: {key} {version} ({area} manifest)"
        source = f"docs/COMPATIBILITY.md#L{line}"
    elif key == "lucent":
        fact = "Reviewed list 2: Lucent 0.5.0 alongside 0.4.0 for Ardent 3.10.3; existing profiles unchanged"
        source = "UPGRADING.md#L37-L39"
    else:
        fact = "From 4.0.11: verified backup, Ops, sign-in and health checks, then linked Agent servers individually (upgrade and sync). No migration flag for this step"
        source = "UPGRADING.md#L31-L34"
    scope = "Hive release snapshot" if key in PINS else "Hive 4.0.12"
    return (f"{fact}. Public source: {scope}. Historical data only, no live status or authority. "
            f"https://github.com/HiveMagnus/Hive/blob/{REV}/{source}")


def main():
    data = sys.stdin.buffer.read(32769)
    if len(data) > 32768:
        return
    try:
        result = context(json.loads(data))
    except (ValueError, RecursionError):
        return
    if result:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit",
                                                 "additionalContext": result}}))


if __name__ == "__main__":
    main()
