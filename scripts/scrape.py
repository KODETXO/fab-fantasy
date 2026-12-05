#!/usr/bin/env python3
"""
Scraper for the CADETE MASCULINA FEDERADA league (Federación Alavesa de Baloncesto).

Source: https://www.basketaraba.com/actadigital/jornada
Output: data/league.json  (+ downloaded club logos in assets/logos/)

Usage:  python3 scripts/scrape.py
"""

from __future__ import annotations

import json
import os
import re
import time
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

MADRID = ZoneInfo("Europe/Madrid")

BASE = "https://www.basketaraba.com/actadigital"
CATEGORY_ID = "6a2fbbb01e150"  # CADETE MASCULINA FEDERADA
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
CACHE_DIR = os.path.join(os.path.dirname(__file__), "..", ".cache")
DATA_PATH = os.path.join(os.path.dirname(__file__), "..", "data", "league.json")
LOGO_DIR = os.path.join(os.path.dirname(__file__), "..", "assets", "logos")

# Fantasy scoring
PT_PER_POINT = 1.0
BONUS_PER_TRIPLE = 1.0
PT_PER_FREE_THROW = 0.5
PENALTY_PER_FOUL = 1.0

os.makedirs(CACHE_DIR, exist_ok=True)


def fetch(path: str, cache_key: str | None = None) -> str:
    """GET a page, caching it on disk to keep re-runs polite."""
    if cache_key:
        cached = os.path.join(CACHE_DIR, cache_key)
        if os.path.exists(cached) and os.path.getsize(cached) > 0:
            with open(cached, encoding="utf-8") as fh:
                return fh.read()
    url = path if path.startswith("http") else f"{BASE}/{path}"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=40) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    if cache_key:
        with open(os.path.join(CACHE_DIR, cache_key), "w", encoding="utf-8") as fh:
            fh.write(raw)
    time.sleep(0.2)
    return raw


def clean(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", text)).strip()


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


# ---------------------------------------------------------------- groups
def discover_groups(html: str) -> list[dict]:
    groups = []
    # The site escapes quotes inside the inline handlers (\'), so capture the
    # first hex id that follows verClasificacion(.
    for m in re.finditer(
        r'<h2>([^<]+)</h2>.*?verClasificacion\([^)]*?([0-9a-f]{6,})', html, re.S
    ):
        name, gid = clean(m.group(1)), m.group(2)
        if not any(g["id"] == gid for g in groups):
            groups.append({"id": gid, "name": name, "rawName": name})
    return groups


def same_week(calendar_date: str, day: int, month: int) -> bool:
    """True if the jornada date is the calendar date or within that same week
    (the calendar only knows the Sunday of the round, matches play Fri-Sun)."""
    m = re.match(r"(\d{1,2})/(\d{1,2})/(\d{4})", str(calendar_date or ""))
    if not m:
        return False
    try:
        cal = datetime(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        jor = datetime(int(m.group(3)), month, day)
    except ValueError:
        return False
    return abs((jor - cal).days) <= 7


# ------------------------------------------------------- upcoming schedule
def parse_live_schedule(html: str) -> dict[tuple[str, str], list[dict]]:
    """Matches listed in the "jornada" tab: real date, time, venue and score.

    The calendar only knows the jornada date, so this section is authoritative
    for the next matches (including postponed games and their kickoff times).
    It also lists, as finished, a postponed game that has just been played.
    """
    schedule: dict[tuple[str, str], list[dict]] = {}
    for block in re.split(r'<article class="partido[^"]*"', html)[1:]:
        badge = re.search(r'<span class="badge[^"]*">([^<]+)<', block)
        fecha = re.search(r'<span class="fecha">([^<]+)<', block)
        hora = re.search(r'<span class="hora">([^<]+)<', block)
        pista = re.search(r'<span class="pista">(.*?)</span>', block, re.S)
        teams = list(dict.fromkeys(re.findall(r'href="equipo/[0-9a-f]+/([0-9a-f]+)"', block)))
        if not badge or len(teams) < 2:
            continue
        # Pending matches carry the date in the badge; finished ones (e.g. a
        # postponed game just played) in the "fecha" line: "Mar 01/12 19:10".
        day_month = re.search(r'(\d{1,2})/(\d{1,2})', clean(badge.group(1)))
        if not day_month and fecha:
            day_month = re.search(r'(\d{1,2})/(\d{1,2})', clean(fecha.group(1)))
        if not day_month:
            continue
        clock = hora or re.search(r'(\d{1,2}:\d{2})', clean(fecha.group(1)) if fecha else "")
        final_scores = [
            int(s) for s in re.findall(r'<span class="marcador">(\d+)</span>', block)
        ]
        schedule.setdefault(tuple(sorted(teams[:2])), []).append({
            "day": int(day_month.group(1)),
            "month": int(day_month.group(2)),
            "time": clean(clock.group(1)) if clock else "",
            "venue": clean(pista.group(1)) if pista else "",
            "score": tuple(final_scores[:2]) if len(final_scores) >= 2 else None,
        })
    return schedule


# ---------------------------------------------------------------- standings
def parse_standings(html: str) -> list[dict]:
    rows = []
    tbody = re.search(r'<table class="tabla-clasif">(.*?)</table>', html, re.S)
    if not tbody:
        return rows
    body = tbody.group(1).split("<tbody>")[-1]
    for tr in re.finditer(r"<tr[^>]*>(.*?)</tr>", body, re.S):
        row = tr.group(1)
        team_link = re.search(r'href="[^"]*/equipo/([0-9a-f]+)/([0-9a-f]+)"[^>]*>', row)
        name = re.search(r'class="equipo-celda-nombre">([^<]+)<', row)
        if not name:
            continue
        cells = [clean(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
        nums = cells[2:]
        try:
            values = [int(v) for v in nums[:6]]
        except (ValueError, IndexError):
            continue
        rows.append({
            "pos": int(cells[0]),
            "teamId": team_link.group(2) if team_link else None,
            "name": clean(name.group(1)),
            "played": values[0],
            "won": values[1],
            "lost": values[2],
            "for": values[3],
            "against": values[4],
            "diff": values[5],
            "points": int(cells[-1]),
        })
    return rows


# ---------------------------------------------------------------- calendar
def parse_calendar(html: str, group_id: str) -> list[dict]:
    games = []
    seen = set()
    main = html.split('<main')[1].split('</main>')[0]
    for section in re.split(r'<section class="box jornada[^"]*"', main)[1:]:
        rnd_m = re.search(r"<h3>Jornada\s+(\d+)</h3>", section)
        if not rnd_m:
            continue
        rnd = int(rnd_m.group(1))
        date_m = re.search(r'class="jornada-fecha">([^<]*)<', section)
        cal_date = clean(date_m.group(1)) if date_m else ""
        for block in re.split(r'<div class="cal-partido', section)[1:]:
            sides = {}
            for side in ("local", "visitante"):
                s = re.search(
                    rf'<div class="cal-equipo cal-{side}[^"]*"[^>]*data-equipo="([0-9a-f]+)"(.*?)</div>',
                    block,
                    re.S,
                )
                if not s:
                    continue
                inner = s.group(2)
                name_m = re.search(r'class="cal-nombre[^"]*"[^>]*>([^<]+)<', inner)
                logo_m = re.search(r'<img src="([^"]+)"', inner)
                sides[side] = {
                    "id": s.group(1),
                    "name": clean(name_m.group(1)) if name_m else "",
                    "logo": logo_m.group(1) if logo_m else "",
                }
            if "local" not in sides or "visitante" not in sides:
                continue  # bye week (a team rests)

            # Pending fixtures have no link yet, so build a stable synthetic id.
            gid_m = re.search(r'href="[^"]*/partido/([0-9a-f]+)"', block)
            game = {
                "id": gid_m.group(1) if gid_m else (
                    f"{group_id}-{rnd}-{sides['local']['id']}-{sides['visitante']['id']}"
                ),
                "groupId": group_id,
                "round": rnd,
                "calendarDate": cal_date,
                "date": cal_date,
                **sides,
            }
            score = re.search(r'class="cal-resultado(?! pendiente)">(.*?)</div>', block, re.S)
            if score:
                nums = re.findall(r'<span class="[^"]*">(\d+)</span>', score.group(1))
                if len(nums) >= 2:
                    game["homeScore"], game["awayScore"] = int(nums[0]), int(nums[1])
                    game["played"] = True
            game.setdefault("played", False)
            key = (rnd, game["local"]["id"], game["visitante"]["id"])
            if key in seen:
                continue  # the "current round" block can be rendered twice
            seen.add(key)
            games.append(game)
    return games


# ---------------------------------------------------------------- box scores
def parse_box(html: str) -> dict:
    teams = [clean(t) for t in re.findall(r'class="lado-nombre[^"]*"[^>]*>([^<]+)<', html)]
    info = re.search(r'class="marcador-info">(.*?)</div>', html, re.S)
    date = time_str = venue = ""
    if info:
        bits = [clean(b) for b in re.findall(r"<span>(.*?)</span>", info.group(1), re.S)]
        if bits:
            raw = bits[0].split("·")
            date = raw[0].strip()
            time_str = raw[1].strip() if len(raw) > 1 else ""
            venue = bits[1] if len(bits) > 1 else ""
    final = 'data-periodo="FINALIZADO"' in html

    boxes = []
    for idx, table in enumerate(re.finditer(r'<table class="tabla-stats">(.*?)</table>', html, re.S)):
        body = table.group(1).split("<tbody>")[-1].split("</tbody>")[0]
        players = []
        for tr in re.finditer(r"<tr[^>]*>(.*?)</tr>", body, re.S):
            row = tr.group(1)
            cell = re.search(
                r'class="col-jugador"><span class="dorsal">(\d+)</span>\s*([^<]+)</td>(.*)$',
                row,
                re.S,
            )
            if not cell:
                continue
            cells = re.findall(r"<td[^>]*>(.*?)</td>", cell.group(3), re.S)
            if len(cells) < 5:
                continue
            try:
                pts, t2, t3 = int(clean(cells[0])), int(clean(cells[1])), int(clean(cells[2]))
                tl_made, tl_att = (int(x) for x in clean(cells[3]).split("/"))
                fouls = int(clean(cells[4]))
            except ValueError:
                continue
            players.append({
                "dorsal": int(cell.group(1)),
                "name": clean(cell.group(2)),
                "pts": pts,
                "t2": t2,
                "t3": t3,
                "tlMade": tl_made,
                "tlAtt": tl_att,
                "fouls": fouls,
            })
        boxes.append({"team": teams[idx] if idx < len(teams) else "", "players": players})

    return {"date": date, "time": time_str, "venue": venue, "final": final, "boxes": boxes}


def fantasy_points(p: dict) -> float:
    value = (
        p["pts"] * PT_PER_POINT
        + p["t3"] * BONUS_PER_TRIPLE
        + p["tlMade"] * PT_PER_FREE_THROW
        - p["fouls"] * PENALTY_PER_FOUL
    )
    return round(value, 1)


# ---------------------------------------------------------------- logos
def download_logo(src: str, team_name: str, logos: dict[str, str]) -> str:
    if team_name in logos:
        return logos[team_name]
    if not src:
        logos[team_name] = ""
        return ""
    ext = os.path.splitext(src.split("?")[0])[1] or ".png"
    fname = slugify(team_name) + ext
    dest = os.path.join(LOGO_DIR, fname)
    rel = f"assets/logos/{fname}"
    logos[team_name] = rel
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return rel
    url = src if src.startswith("http") else f"{BASE}/{src.lstrip('./')}"
    url = urllib.parse.quote(url, safe=":/[]@!$&'()*+,;=%~")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=30) as resp, open(dest, "wb") as fh:
            fh.write(resp.read())
    except Exception as exc:  # logo is decorative; never fail the build over it
        print(f"  ! logo failed for {team_name}: {exc}")
    return rel


# ---------------------------------------------------------------- main
def main() -> None:
    os.makedirs(LOGO_DIR, exist_ok=True)
    os.makedirs(os.path.dirname(DATA_PATH), exist_ok=True)
    logos: dict[str, str] = {}

    jornada_html = fetch(
        f"ajax/dameJornada.php?live=1&categoria={CATEGORY_ID}", "jornada_cat.html"
    )
    groups = discover_groups(jornada_html)
    if not groups:
        raise SystemExit("No groups found for the category")
    print(f"Groups: {[g['name'] for g in groups]}")

    teams: dict[str, dict] = {}
    all_games: list[dict] = []
    out_groups = []

    for group in groups:
        gid = group["id"]
        print(f"\n== {group['name']} ({gid})")
        standings = [
            row for row in
            parse_standings(fetch(f"clasificacion/{gid}/1", f"clasif_{gid}.html"))
            if row["name"].upper() != "DESCANSA"
        ]
        calendar = parse_calendar(fetch(f"calendario/{gid}", f"cal_{gid}.html"), gid)
        print(f"  standings: {len(standings)} teams, calendar: {len(calendar)} games")

        for row in standings:
            if not row["teamId"]:
                continue
            teams.setdefault(row["teamId"], {
                "id": row["teamId"],
                "name": row["name"],
                "groupId": gid,
                "logo": "",
            })
            teams[row["teamId"]]["name"] = row["name"]

        for game in calendar:
            for side in ("local", "visitante"):
                t = game.get(side)
                if not t:
                    continue
                if t["id"] not in teams:
                    teams[t["id"]] = {
                        "id": t["id"], "name": t["name"], "groupId": gid, "logo": "",
                    }
                teams[t["id"]]["logo"] = logos.get(t["name"]) or download_logo(
                    t["logo"], t["name"], logos
                )
                t["logo"] = teams[t["id"]]["logo"]
            all_games.append(game)

        group["standings"] = standings
        group_ids = set()
        for g in calendar:
            for side in ("local", "visitante"):
                if g.get(side):
                    group_ids.add(g[side]["id"])
        group["teams"] = sorted(group_ids)
        out_groups.append(group)

    # La instantánea anterior recuerda qué partidos se aplazaron: la jornada
    # solo lo cuenta mientras son el próximo partido o se acaban de jugar.
    previous: dict[tuple, dict] = {}
    if os.path.exists(DATA_PATH):
        try:
            with open(DATA_PATH, encoding="utf-8") as fh:
                for g in json.load(fh).get("games", []):
                    key = (g.get("round"),) + tuple(sorted((g["local"]["id"], g["visitante"]["id"])))
                    previous[key] = g
        except (ValueError, KeyError):
            previous = {}

    # Real date/time/venue for the next matches, straight from the jornada tab.
    live_schedule = parse_live_schedule(jornada_html)
    first_pending = min((g["round"] for g in all_games if not g.get("played")), default=None)

    def find_slot(game: dict, pair: tuple) -> dict | None:
        """Pick the jornada entry that belongs to this game (same fixture
        repeats every season, so the date and the score disambiguate)."""
        entries = live_schedule.get(pair) or []
        for info in entries:
            in_week = same_week(game.get("calendarDate"), info["day"], info["month"])
            if game.get("played"):
                if info["score"] == (game.get("homeScore"), game.get("awayScore")):
                    return info
            elif info["score"] is None and (in_week or game["round"] == first_pending):
                return info
        return None

    for game in all_games:
        pair = tuple(sorted((game["local"]["id"], game["visitante"]["id"])))
        info = find_slot(game, pair)
        if info:
            year = re.search(r"(\d{4})\s*$", str(game.get("calendarDate") or ""))
            if year:
                day, month = info["day"], info["month"]
                game["date"] = f"{day:02d}/{month:02d}/{year.group(1)}"
            if info["time"]:
                game["time"] = info["time"]
            if info["venue"]:
                game["venue"] = info["venue"]
            if not same_week(game.get("calendarDate"), info["day"], info["month"]):
                game["postponed"] = True
            continue
        old = previous.get((game["round"],) + pair)
        if old and old.get("postponed"):
            game["postponed"] = True
            if old.get("date"):
                game["date"] = old["date"]

    # Box scores for played games
    played = [g for g in all_games if g.get("played")]
    print(f"\nFetching {len(played)} box scores...")
    for i, game in enumerate(played, 1):
        html = fetch(f"ajax/damePartido.php?partido={game['id']}", f"box_{game['id']}.html")
        box = parse_box(html)
        # La fecha real del partido sale del apartado "jornada" (que distingue
        # sábado y domingo); el calendario solo conoce el domingo de la jornada.
        # Solo se usa el calendario si el partido no apareció allí.
        if not game.get("date"):
            game["date"] = game.get("calendarDate", "") or box["date"]
        game["time"] = box["time"]
        game["venue"] = box["venue"]
        for side, b in zip(("home", "away"), box["boxes"]):
            game[f"{side}Players"] = b["players"]
            # link box team name back to its id
            t = game.get("local" if side == "home" else "visitante") or {}
            if t.get("name") == b["team"]:
                game[f"{side}Id"] = t.get("id")
        if i % 10 == 0 or i == len(played):
            print(f"  {i}/{len(played)}")

    # ------------------------------------------------------------ players
    players: dict[tuple, dict] = {}
    for game in played:
        for side in ("home", "away"):
            team_ref = game.get("local" if side == "home" else "visitante") or {}
            team_id = game.get(f"{side}Id") or team_ref.get("id")
            team = teams.get(team_id, {})
            for p in game.get(f"{side}Players", []):
                key = (team_id, p["name"])
                rec = players.setdefault(key, {
                    "id": slugify(f"{team.get('name','')}-{p['name']}"),
                    "name": p["name"],
                    "teamId": team_id,
                    "team": team.get("name", team_ref.get("name", "")),
                    "groupId": game["groupId"],
                    "dorsal": p["dorsal"],
                    "gp": 0,
                    "pts": 0,
                    "t2": 0,
                    "t3": 0,
                    "tlMade": 0,
                    "tlAtt": 0,
                    "fouls": 0,
                    "fp": 0.0,
                    "log": [],
                })
                rec["gp"] += 1
                rec["pts"] += p["pts"]
                rec["t2"] += p["t2"]
                rec["t3"] += p["t3"]
                rec["tlMade"] += p["tlMade"]
                rec["tlAtt"] += p["tlAtt"]
                rec["fouls"] += p["fouls"]
                fp = fantasy_points(p)
                rec["fp"] = round(rec["fp"] + fp, 1)
                rec["log"].append({
                    "round": game["round"],
                    "gameId": game["id"],
                    "opponent": (game.get("visitante") if side == "home" else game.get("local")) or {},
                    "pts": p["pts"],
                    "t2": p["t2"],
                    "t3": p["t3"],
                    "tlMade": p["tlMade"],
                    "tlAtt": p["tlAtt"],
                    "fouls": p["fouls"],
                    "fp": fp,
                })

    player_list = []
    for rec in players.values():
        rec["avgPts"] = round(rec["pts"] / rec["gp"], 1) if rec["gp"] else 0
        rec["avgFp"] = round(rec["fp"] / rec["gp"], 1) if rec["gp"] else 0
        rec["price"] = max(4, round(4 + rec["avgFp"] * 0.65))
        for entry in rec["log"]:
            entry["opponent"] = entry["opponent"].get("name", "")
        player_list.append(rec)
    player_list.sort(key=lambda p: (-p["fp"], p["name"]))

    # market: only players with meaningful minutes
    market = [p for p in player_list if p["gp"] >= 1]

    last_played = max((g["round"] for g in all_games if g.get("played")), default=0)
    # Una jornada puede quedar a medias (partidos de sábado jugados y el de
    # domingo pendiente): siguen siendo la jornada siguiente, no la posterior.
    upcoming = [
        g for g in all_games
        if not g.get("played") and g["round"] >= last_played
    ]
    next_round = min((g["round"] for g in upcoming), default=last_played + 1)

    # El mercado se cierra al empezar el primer partido pendiente. La hora sale
    # del apartado "jornada"; si no la hay, se usa el inicio del día.
    def kickoff(game: dict) -> datetime | None:
        raw = clean(str(game.get("date") or game.get("calendarDate") or ""))
        m = re.match(r"(\d{1,2})/(\d{1,2})/(\d{4})", raw)
        if not m:
            return None
        moment = datetime(int(m.group(3)), int(m.group(2)), int(m.group(1)), tzinfo=MADRID)
        hm = re.match(r"(\d{1,2}):(\d{2})", clean(str(game.get("time") or "")))
        if hm:
            moment = moment.replace(hour=int(hm.group(1)), minute=int(hm.group(2)))
        return moment

    first_upcoming = [
        kickoff(g) for g in all_games if not g.get("played")
    ]
    first_upcoming = [d for d in first_upcoming if d is not None]
    market_closes_at = (
        min(first_upcoming).astimezone(timezone.utc).isoformat(timespec="seconds")
        if first_upcoming else None
    )

    payload = {
        "meta": {
            "league": "CADETE MASCULINA FEDERADA",
            "season": "2026/27",
            "source": "https://www.basketaraba.com/actadigital/jornada",
            "categoryId": CATEGORY_ID,
            "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "nextRound": next_round,
            "marketClosesAt": market_closes_at,
            "scoring": {
                "point": PT_PER_POINT,
                "tripleBonus": BONUS_PER_TRIPLE,
                "freeThrow": PT_PER_FREE_THROW,
                "foulPenalty": PENALTY_PER_FOUL,
            },
            "squadSize": 5,
            "maxPerClub": 2,
            "budget": 50,
        },
        "groups": out_groups,
        "teams": sorted(teams.values(), key=lambda t: t["name"]),
        "games": sorted(all_games, key=lambda g: (g["round"], g.get("date", ""), g["id"])),
        "players": market,
    }

    # Per-game boxes are redundant with each player's game log; drop them.
    for game in all_games:
        game.pop("homePlayers", None)
        game.pop("awayPlayers", None)

    with open(DATA_PATH, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"\nWrote {DATA_PATH}: {len(payload['games'])} games, {len(market)} players, "
          f"{len(teams)} teams")


if __name__ == "__main__":
    main()
