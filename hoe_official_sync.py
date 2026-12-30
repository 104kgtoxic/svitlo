#!/usr/bin/env python3
"""Small stdlib-only synchronizer for the official Shepetivka RЕМ data.

It intentionally reads only the operator's public news/queue pages and writes a
local JSON snapshot. No Alerts Energy key is used here.
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
import urllib.parse
import urllib.request
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree as ET
from zoneinfo import ZoneInfo

BASE = "https://hoe.com.ua"
QUEUE_PAGE = f"{BASE}/page/pogodinni-vidkljuchennja"
NEWS_PAGE = f"{BASE}/post/novini-kompaniji"
OUT = Path(__file__).with_name("public") / "data" / "hoe-shepetivka.json"
UA_MONTHS = {"січня": 1, "лютого": 2, "березня": 3, "квітня": 4, "травня": 5, "червня": 6,
             "липня": 7, "серпня": 8, "вересня": 9, "жовтня": 10, "листопада": 11, "грудня": 12}
NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "ShepetivkaOutagesPrototype/1.0", "Accept": "text/html,*/*"})
    last_error = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20) as response:
                return response.read()
        except Exception as exc:
            last_error = exc
            if attempt < 2:
                import time
                time.sleep(2 ** attempt)
    raise RuntimeError(f"GET failed after 3 attempts: {url}: {last_error}")


def clean(text: str) -> str:
    return re.sub(r"\s+", " ", text.replace("\xa0", " ")).strip()


def value_id(*parts: str) -> str:
    source = "|".join(part.casefold().strip() for part in parts)
    return "hoe:" + hashlib.sha1(source.encode("utf-8")).hexdigest()[:20]


def house_label(value: str) -> str | None:
    value = clean(value).replace("\\", "/")
    value = re.sub(r"\s*/\s*", "/", value)
    value = re.sub(r"(?<=\d)[\s-]*([А-ЯІЇЄҐа-яіїєґ])(?=/|$)", lambda m: m.group(1).upper(), value)
    value = value.rstrip(" .-")
    return value if re.search(r"\d", value) else None


def split_houses(value: str) -> list[str]:
    result: list[str] = []
    previous = ""
    for raw in value.split(","):
        item = clean(raw)
        if not item:
            continue
        if previous and re.match(r"^(п|під|кв|корп|прим)\.?\s*\d", item, re.I):
            item = f"{previous} {item}"
        label = house_label(item)
        if label:
            result.append(label)
            previous = label
    return result


def xlsx_rows(data: bytes) -> list[list[str]]:
    with zipfile.ZipFile(__import__("io").BytesIO(data)) as book:
        shared = []
        if "xl/sharedStrings.xml" in book.namelist():
            root = ET.fromstring(book.read("xl/sharedStrings.xml"))
            for item in root.findall("m:si", NS):
                shared.append("".join(node.text or "" for node in item.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t")))
        sheet = ET.fromstring(book.read("xl/worksheets/sheet1.xml"))
        rows: list[list[str]] = []
        for row in sheet.findall(".//m:row", NS):
            values = [""] * 4
            for cell in row.findall("m:c", NS):
                ref = cell.attrib.get("r", "A1")
                letters = "".join(c for c in ref if c.isalpha()).upper()
                index = 0
                for char in letters:
                    index = index * 26 + ord(char) - 64
                index -= 1
                if index < 0 or index >= 4:
                    continue
                node = cell.find("m:v", NS)
                if node is None:
                    value = ""
                elif cell.attrib.get("t") == "s":
                    value = shared[int(node.text)] if int(node.text) < len(shared) else ""
                else:
                    value = node.text or ""
                values[index] = value
            rows.append(values)
        return rows


def find_xlsx(page: str) -> str:
    candidates = re.findall(r'href=["\']([^"\']*Черги_на_відключення_Шепетівський_РЕМ_[^"\']+\.xlsx)["\']', page, re.I)
    if not candidates:
        raise RuntimeError("official Shepetivka RЕМ XLSX was not found")
    path = max(candidates, key=lambda item: re.search(r"(\d{8})", item).group(1) if re.search(r"(\d{8})", item) else "0")
    return BASE + urllib.parse.quote(path, safe="/:?=&%")


def parse_queues(page: str) -> tuple[list[dict], list[dict], dict, dict, dict]:
    workbook_url = find_xlsx(page)
    rows = xlsx_rows(get(workbook_url))
    header = next((i for i, row in enumerate(rows) if {clean(x).casefold() for x in row} >= {"населений пункт", "вулиця", "список будинків", "черга/підчерга"}), None)
    if header is None:
        raise RuntimeError("official queue workbook header changed")
    settlements: dict[str, str] = {}
    streets: dict[str, dict] = {}
    settlement_streets: dict[str, list[str]] = {}
    houses: dict[str, set[str]] = {}
    assignments: dict[str, list[dict]] = {}
    for settlement, raw_street, raw_houses, raw_queue in rows[header + 1:]:
        settlement = clean(settlement)
        if not settlement:
            continue
        street = clean(raw_street)
        queue_match = re.search(r"(\d{1,2})\s*[.,]\s*(\d{1,2})", raw_queue)
        if not street or not queue_match:
            continue
        queue = f"{int(queue_match.group(1))}.{int(queue_match.group(2))}"
        settlement_id = value_id("settlement", settlement)
        sid = value_id("street", settlement, street)
        settlements[settlement_id] = settlement
        streets[sid] = {"value": sid, "label": street, "settlement": settlement_id}
        settlement_streets.setdefault(settlement_id, [])
        if sid not in settlement_streets[settlement_id]:
            settlement_streets[settlement_id].append(sid)
        houses.setdefault(sid, set())
        for house in split_houses(raw_houses):
            houses[sid].add(house)
            key = f"{sid}|{house}"
            assignments.setdefault(key, [])
            item = {"operator": "АТ «Хмельницькобленерго»", "supplier_name": "АТ «Хмельницькобленерго»", "supplier_slug": "khmelnytska_oblast_oblenergo", "queue": queue, "source": "hoe_official_xlsx"}
            if item not in assignments[key]:
                assignments[key].append(item)
    settlement_items = [{"value": sid, "label": label} for sid, label in sorted(settlements.items(), key=lambda item: item[1])]
    street_items = sorted(streets.values(), key=lambda item: (item["settlement"], item["label"]))
    return (settlement_items, street_items,
            {sid: sorted(values) for sid, values in houses.items()}, assignments,
            {sid: sorted(values) for sid, values in settlement_streets.items()})


def parse_schedule_text(markup: str, day: date) -> dict[str, dict]:
    text = re.sub(r"<br\s*/?>", "\n", markup, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = clean(text)
    result = {}
    pattern = re.compile(r"Підчерга\s*(\d{1,2})\s*[.,]\s*(\d{1,2})\s*[–—-]\s*([^\n]+?)(?=Підчерга|$)", re.I)
    for match in pattern.finditer(text):
        queue = f"{int(match.group(1))}.{int(match.group(2))}"
        hours = match.group(3).strip(" .")
        intervals = []
        if not re.search(r"вимкнень\s+немає", hours, re.I):
            for start_h, start_m, end_h, end_m in re.findall(r"(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})", hours):
                intervals.append({"start": f"{int(start_h):02d}:{start_m}", "end": f"{int(end_h):02d}:{end_m}"})
        values = [0] * 24
        for interval in intervals:
            start = int(interval["start"][:2])
            end = int(interval["end"][:2])
            for hour in range(start, min(end, 24)):
                values[hour] = 1
        result[queue] = {"initiator": "khmelnytska_oblast_oblenergo", "queue": queue, "today": values, "today_possible": [], "today_date": day.isoformat(), "today_status": "ScheduleApplies", "intervals": intervals, "source": "hoe_official_news"}
    return result


def parse_schedules(news: str, now: date) -> dict[str, dict]:
    found: dict[str, dict] = {}
    links = re.findall(r'<a\s+href=["\']([^"\']+)["\'][^>]*>([^<]*(?:ГПВ|відключення|обмежень)[^<]*)</a>', news, re.I)
    for path, title in links:
        match = re.search(r"на\s+(\d{1,2})\s+([а-яіїє]+)", title.casefold())
        month = next((number for name, number in UA_MONTHS.items() if match and name.startswith(match.group(2))), None)
        if not match or month is None:
            continue
        target = date(now.year + (1 if month == 1 and now.month == 12 else 0), month, int(match.group(1)))
        if target not in (now, now + timedelta(days=1)):
            continue
        day_markup = get(urllib.parse.urljoin(BASE, path)).decode("utf-8", "replace")
        parsed = parse_schedule_text(day_markup, target)
        if parsed:
            found.update({f"{target.isoformat()}|{queue}": schedule for queue, schedule in parsed.items()})
    return found


def main() -> int:
    now = datetime.now(ZoneInfo("Europe/Kyiv")).date()
    queue_page = get(QUEUE_PAGE).decode("utf-8", "replace")
    settlements, streets, houses, assignments, settlement_streets = parse_queues(queue_page)
    schedules = parse_schedules(get(NEWS_PAGE).decode("utf-8", "replace"), now)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {"version": 2, "source": "hoe_official", "fetched_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"), "settlements": settlements, "streets": streets, "settlement_streets": settlement_streets, "houses": houses, "assignments": assignments, "schedules": schedules}
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"settlements": len(settlements), "streets": len(streets), "addresses": len(assignments), "schedules": len(schedules), "file": str(OUT)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"hoe_official_sync: {exc}", file=sys.stderr)
        raise
