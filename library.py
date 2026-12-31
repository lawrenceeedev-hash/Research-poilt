from db import *
from providers import norm, reasons, match, fetch, fetch_classics, doi
import domain_profiles as dp
import threading
import time
import re
import math
import hashlib
import screening
import analysis_engine as analysis
from difflib import SequenceMatcher

PROVIDERS = ("Crossref", "OpenAlex", "arXiv")
FORMAL = ("journal", "conference")
status = {
    "running": False,
    "current": "",
    "errors": [],
    "last": "",
    "result": [],
    "mode": "normal",
}
lock = threading.Lock()


def store(db, item, provider, feeds, watches, notify=False):
    """Create one event per work. Merge metadata only on strong identity."""
    if not item["title"] or not item["key"]:
        return
    ids = set(item["ids"] + [item["key"]])
    matches = {
        r[0]
        for key in ids
        for r in db.execute(
            "select work_id from work_identifier where external_id=?", (key,)
        )
    }
    key = item["key"]
    current = db.execute("select * from edition where edition_key=?", (key,)).fetchone()
    if current:
        matches.add(current["work_id"])
    title = norm(item["title"])
    author = norm(next(iter(item["authors"]), ""))
    similar = False
    if not matches and author:
        for row in db.execute(
            "select w.id,w.title,d.authors,e.kind from work w join edition e on e.work_id=w.id join details d on d.id=e.id where w.merged_into is null"
        ):
            if norm(next(iter(json.loads(row["authors"])), "")) != author:
                continue
            previous = norm(row["title"])
            equivalent = previous == title or (
                min(len(previous), len(title)) > 42
                and (previous.endswith(title) or title.endswith(previous))
                and len(item["authors"]) > 1
                and json.loads(row["authors"])[:2] == item["authors"][:2]
            )
            if equivalent and (row["kind"] not in FORMAL or item["kind"] not in FORMAL):
                matches.add(row["id"])
            elif SequenceMatcher(None, previous, title).ratio() > 0.9:
                similar = True
    if len(matches) > 1:
        chosen = min(matches)
        for other in matches - {chosen}:
            merge(db, chosen, other)
    new = not matches
    wid = (
        db.execute("insert into work(title) values(?)", (item["title"],)).lastrowid
        if new
        else min(matches)
    )
    formal = db.execute(
        "select 1 from edition where work_id=? and kind in ('journal','conference')",
        (wid,),
    ).fetchone()
    if item["kind"] in FORMAL:
        db.execute("update work set title=? where id=?", (item["title"], wid))
    for identifier in ids:
        db.execute(
            "insert or ignore into work_identifier values('external',?,?)",
            (identifier, wid),
        )
    if not current:
        eid = db.execute(
            "insert into edition(work_id,kind,edition_key,public_date,venue,url,status) values(?,?,?,?,?,?,?)",
            (
                wid,
                item["kind"],
                key,
                item["date"],
                item["venue"],
                item["url"],
                "review" if new and similar else "active",
            ),
        ).lastrowid
    else:
        eid = current["id"]
        if (
            current["kind"] not in FORMAL
            and item["kind"] in FORMAL
            or provider == "Crossref"
            and item["kind"] != "unknown"
        ):
            db.execute(
                "update edition set kind=?,venue=?,public_date=?,url=? where id=?",
                (item["kind"], item["venue"], item["date"], item["url"], eid),
            )
    citations = int(item.get("citations") or 0)
    refs_json = dump(item.get("references") or [])
    concepts_json = dump(item.get("concepts") or [])
    cited_at = now() if citations > 0 or item.get("references") else ""
    db.execute(
        """insert into details(id,authors,abstract,provider,ids,pdf,citations,references_json,concepts_json,cited_updated)
        values(?,?,?,?,?,?,?,?,?,?) on conflict(id) do update set
    abstract=case when length(excluded.abstract)>length(abstract) then excluded.abstract else abstract end,
    authors=case when authors='[]' then excluded.authors else authors end,
    pdf=case when pdf='' then excluded.pdf else pdf end,
    provider=case when instr(provider,excluded.provider)=0 then provider||' · '||excluded.provider else provider end,
    citations=max(citations, excluded.citations),
    references_json=case when excluded.references_json<>'[]' then excluded.references_json else references_json end,
    concepts_json=case when excluded.concepts_json<>'[]' then excluded.concepts_json else concepts_json end,
    cited_updated=case when excluded.cited_updated<>'' then excluded.cited_updated else cited_updated end""",
        (
            eid,
            dump(item["authors"]),
            item["abstract"],
            provider,
            dump(item["ids"]),
            item["pdf"],
            citations,
            refs_json,
            concepts_json,
            cited_at,
        ),
    )
    payload = dump(item)
    sig = hashlib.sha256(payload.encode()).hexdigest()
    db.execute(
        "insert or ignore into observation(provider,provider_key,observed_at,digest,raw_ref) values(?,?,?,?,?)",
        (provider, key, now(), sig, payload),
    )
    db.execute(
        "insert or ignore into observation_match select id,?,'metadata' from observation where provider=? and provider_key=? and digest=?",
        (eid, provider, key, sig),
    )
    db.executemany(
        "insert or ignore into tags values(?,?)", [(wid, f["id"]) for f in feeds]
    )
    db.execute(
        "insert or ignore into personal(work_id,state) values(?,?)", (wid, "未读")
    )
    index_paper(db, wid)
    hits = reasons(item, watches)
    if (
        not notify
        or similar
        or db.execute(
            "select 1 from edition where work_id=? and status='review'", (wid,)
        ).fetchone()
    ):
        return wid
    event = db.execute(
        "select * from event where work_id=? and kind='new'", (wid,)
    ).fetchone()
    if formal or current or not new:
        if not formal and item["kind"] in FORMAL:
            pending = (
                db.execute(
                    "select * from inbox where event_id=? and visible_at='pending'",
                    (event["id"],),
                ).fetchone()
                if event
                else None
            )
            if pending:
                db.execute(
                    "update event set edition_id=? where id=?", (eid, event["id"])
                )
            else:
                create_event(db, wid, eid, "published", ["正式发表"] + hits, True)
        if event and hits:
            db.execute(
                "update inbox set route='priority', visible_at=? where event_id=? and visible_at='pending'",
                (now(), event["id"]),
            )
            db.execute(
                "update event set reasons=? where id=?",
                (dump(sorted(set(json.loads(event["reasons"]) + hits))), event["id"]),
            )
        return wid
    create_event(db, wid, eid, "new", hits or [f["name"] for f in feeds], bool(hits))
    return wid


def create_event(db, wid, eid, kind, why, priority):
    cur = db.execute(
        "insert or ignore into event(work_id,edition_id,kind,change_key,reasons,created_at) values(?,?,?,?,?,?)",
        (wid, eid, kind, "first", dump(why), now()),
    )
    if cur.rowcount:
        db.execute(
            "insert into inbox(event_id,route,visible_at) values(?,?,?)",
            (
                cur.lastrowid,
                "priority" if priority else "digest",
                now() if priority else "pending",
            ),
        )


def merge(db, keep, other):
    if keep == other:
        return
    if (
        db.execute(
            "select count(*) from work where id in (?,?) and merged_into is null",
            (keep, other),
        ).fetchone()[0]
        != 2
    ):
        raise ValueError("合并目标无效")
    db.execute("PRAGMA defer_foreign_keys=ON")
    db.execute(
        'update edition set work_id=?,status=case when status="review" then "active" else status end where work_id=?',
        (keep, other),
    )
    db.execute("update work_identifier set work_id=? where work_id=?", (keep, other))
    db.execute(
        "insert or ignore into tags select ?,feed_id from tags where work_id=?",
        (keep, other),
    )
    db.execute("delete from tags where work_id=?", (other,))
    for e in rows(db, "select * from event where work_id=?", other):
        duplicate = db.execute(
            "select id from event where work_id=? and kind=?", (keep, e["kind"])
        ).fetchone()
        if duplicate:
            db.execute("delete from inbox where event_id=?", (e["id"],))
            db.execute("delete from event where id=?", (e["id"],))
        else:
            db.execute("update event set work_id=? where id=?", (keep, e["id"]))
    db.execute(
        "update personal set fav=max(fav,(select fav from personal where work_id=?)),state=case when state='未读' then (select state from personal where work_id=?) else state end where work_id=?",
        (other, other, keep),
    )
    db.execute("update work set merged_into=? where id=?", (keep, other))
    db.execute("delete from paper_search where work_id=?", (other,))
    index_paper(db, keep)


def digest(db, force=False):
    cfg = db.execute("select * from pref").fetchone()
    t = dt.datetime.now()
    last = t.replace(
        hour=cfg["hour"], minute=0, second=0, microsecond=0
    ) - dt.timedelta(days=(t.weekday() - cfg["weekday"]) % 7)
    if last > t:
        last -= dt.timedelta(days=7)
    batch = str(last)
    if (
        not force
        and db.execute("select 1 from inbox where batch_key=?", (batch,)).fetchone()
    ):
        return
    items = rows(
        db,
        """select i.event_id,e.id as edition_id, coalesce(d.citations,0) citations, e.public_date
        from inbox i join event v on i.event_id=v.id join edition e on e.id=v.edition_id
        join details d on d.id=e.id
        join personal p on p.work_id=v.work_id join work w on w.id=v.work_id
        where i.visible_at='pending' and v.created_at<=? and p.state='未读'
        order by coalesce(d.citations,0) desc, e.public_date desc""",
        now() if force else last.isoformat(),
    )
    if items:
        ratings = analysis.overview(db)
        items.sort(
            key=lambda r: (
                ratings.get(r["edition_id"], {}).get("score", -1),
                r["citations"],
                r["public_date"] or "",
            ),
            reverse=True,
        )
    db.executemany(
        "update inbox set visible_at=?,batch_key=? where event_id=?",
        [(now(), batch, i["event_id"]) for i in items[: cfg["size"]]],
    )
    db.executemany(
        "update inbox set visible_at='skipped' where event_id=?",
        [(i["event_id"],) for i in items[cfg["size"] :]],
    )


def _project_word_bag(db, pid):
    if not pid:
        return set()
    proj = db.execute("select name,goal from project where id=?", (pid,)).fetchone()
    if not proj:
        return set()
    chunks = [proj["name"] or "", proj["goal"] or ""]
    for r in db.execute(
        """select payload from entry where project_id=? and state='已确认'
        order by id desc limit 20""",
        (pid,),
    ):
        chunks.append(r["payload"] or "")
    return analysis.words(" ".join(chunks))


def descendant_topic_ids(db, topic_id):
    if not topic_id or topic_id <= 0:
        return []
    all_feeds = rows(db, "select id, parent_id from feed")
    children = {}
    for f in all_feeds:
        children.setdefault(f["parent_id"], []).append(f["id"])
    result = []
    stack = [int(topic_id)]
    seen = set()
    while stack:
        cur = stack.pop()
        if cur in seen:
            continue
        seen.add(cur)
        result.append(cur)
        stack.extend(children.get(cur, []))
    return result


def _parse_json_list(raw):
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    if isinstance(raw, str):
        raw = raw.strip()
        if raw.startswith("["):
            try:
                val = json.loads(raw)
                if isinstance(val, list):
                    return [str(x).strip() for x in val if str(x).strip()]
            except Exception:
                pass
        return [x.strip() for x in raw.replace("，", ",").replace("\n", ",").split(",") if x.strip()]
    return []


def list_topics(db):
    feeds = rows(
        db,
        """select id, name, query, enabled, parent_id, description,
        keywords_json, venues_json, color, sort_order
        from feed order by sort_order asc, id asc""",
    )
    tag_map = {}
    for r in db.execute(
        "select t.feed_id, t.work_id from tags t join work w on w.id=t.work_id where w.merged_into is null"
    ):
        tag_map.setdefault(r[0], set()).add(r[1])
    tracker_counts = {
        r[0]: r[1]
        for r in db.execute(
            "select feed_id, count(*) from topic_tracker where feed_id is not null group by feed_id"
        )
    }
    unread_tracker = {
        r[0]: r[1]
        for r in db.execute(
            """select t.feed_id, count(*) from tracker_item i
            join topic_tracker t on t.id=i.tracker_id
            where t.feed_id is not null and i.is_read=0 group by t.feed_id"""
        )
    }
    out = []
    for f in feeds:
        desc_ids = descendant_topic_ids(db, f["id"])
        wids = set()
        for did in desc_ids:
            wids.update(tag_map.get(did, set()))
        out.append(
            dict(
                id=f["id"],
                name=f["name"],
                query=f["query"] or "",
                enabled=f["enabled"],
                parent_id=f["parent_id"],
                description=f["description"] or "",
                keywords=_parse_json_list(f["keywords_json"]),
                venues=_parse_json_list(f["venues_json"]),
                color=f["color"] or "",
                sort_order=f["sort_order"] or 0,
                direct_count=len(tag_map.get(f["id"], set())),
                paper_count=len(wids),
                tracker_count=sum(tracker_counts.get(did, 0) for did in desc_ids),
                unread_tracker=sum(unread_tracker.get(did, 0) for did in desc_ids),
            )
        )
    return out


def save_topic(db, b):
    tid = int(b.get("id") or 0)
    name = str(b.get("name") or "").strip()
    if not name:
        raise ValueError("请填写主题名称")
    query = str(b.get("query") or "").strip()
    description = str(b.get("description") or "").strip()
    keywords = _parse_json_list(b.get("keywords", []))
    venues = _parse_json_list(b.get("venues", []))
    color = str(b.get("color") or "").strip()[:24]
    enabled = int(bool(b.get("enabled", True))) if query else 0
    parent_raw = b.get("parent_id")
    parent_id = int(parent_raw) if parent_raw not in (None, "", 0, "0") else None

    if tid:
        if parent_id == tid or (parent_id and parent_id in descendant_topic_ids(db, tid)):
            raise ValueError("不能将主题移动到自身或子主题下")
        db.execute(
            """update feed set name=?, query=?, enabled=?, parent_id=?, description=?,
            keywords_json=?, venues_json=?, color=? where id=?""",
            (
                name,
                query,
                enabled,
                parent_id,
                description,
                dump(keywords),
                dump(venues),
                color,
                tid,
            ),
        )
        return tid
    new_id = db.execute(
        """insert into feed(name, query, enabled, parent_id, description, keywords_json, venues_json, color)
        values(?,?,?,?,?,?,?,?)""",
        (
            name,
            query,
            enabled,
            parent_id,
            description,
            dump(keywords),
            dump(venues),
            color,
        ),
    ).lastrowid
    return new_id


def delete_topic(db, tid):
    tid = int(tid)
    row = db.execute("select parent_id from feed where id=?", (tid,)).fetchone()
    if not row:
        return True
    db.execute("update feed set parent_id=? where parent_id=?", (row["parent_id"], tid))
    db.execute("delete from tags where feed_id=?", (tid,))
    db.execute("delete from feed where id=?", (tid,))
    return True


def set_paper_topics(db, work_id, topic_ids):
    work_id = int(work_id)
    valid = {
        r[0]
        for r in db.execute("select id from feed").fetchall()
    }
    clean = sorted({int(x) for x in (topic_ids or []) if int(x) in valid})
    db.execute("delete from tags where work_id=?", (work_id,))
    db.executemany(
        "insert or ignore into tags(work_id, feed_id) values(?,?)",
        [(work_id, tid) for tid in clean],
    )
    return clean


def save_paper_note(db, work_id, content="", state=None, fav=None):
    work_id = int(work_id)
    if fav is not None:
        db.execute("update personal set fav=? where work_id=?", (int(bool(fav)), work_id))
    if state is not None and str(state).strip():
        db.execute("update personal set state=? where work_id=?", (str(state).strip(), work_id))
    if content is not None:
        db.execute(
            """insert into paper_note(work_id, content, updated) values(?,?,?)
            on conflict(work_id) do update set content=excluded.content, updated=excluded.updated""",
            (work_id, str(content), now()),
        )
    return True


def _enrich_work(work, profile, project_words=None, core_venues_norm=None, method_norms=None, topic_kw_norms=None, topic_venues_norm=None):
    versions = work["versions"]
    v = versions[0]
    cites = max((int(e.get("citations") or 0) for e in versions), default=0)
    concepts = []
    for e in versions:
        for c in e.get("concepts") or []:
            if c not in concepts:
                concepts.append(c)
    ai_info = v.get("ai")
    ai_score = ai_info["score"] if ai_info else None
    venue_norm = norm(v.get("venue", ""))
    all_core_venues = list(core_venues_norm or ()) + list(topic_venues_norm or ())
    core_venue = bool(
        venue_norm and any(cv and (cv in venue_norm or venue_norm in cv) for cv in all_core_venues)
    )
    title_abs_norm = norm(work["title"] + " " + (v.get("abstract") or "")[:700])
    method_hit = bool(method_norms and any(m in title_abs_norm for m in method_norms))
    topic_kw_hits = (
        sum(1 for kw in (topic_kw_norms or ()) if kw and kw in title_abs_norm)
        if topic_kw_norms
        else 0
    )

    cite_pts = min(15, int(round(math.log1p(cites) * 2.8)))
    year_match = re.match(r"(\d{4})", v.get("public_date") or "")
    if year_match and cites >= 10:
        age = max(1, dt.date.today().year - int(year_match.group(1)) + 1)
        cite_pts = min(18, cite_pts + min(4, int((cites / age) / 6)))

    venue_pts = 5 if core_venue else 0
    kind_pts = 3 if v.get("kind") in FORMAL else 1
    topic_pts = min(4, topic_kw_hits * 2)

    relevance = 0
    if project_words:
        w_bag = analysis.words(
            work["title"] + " " + (v.get("abstract") or "") + " " + " ".join(concepts)
        )
        overlap = len(w_bag & project_words)
        relevance = min(100, overlap * 18)

    if ai_score is not None:
        # AI multi-dimensional review (novelty 35% + rigor 30% + usefulness 20% + reproduction 15%) drives 75% of recommendation rank
        fulltext_bonus = 4 if ai_info.get("level") in ("PDF 文本", "PDF 节选") else 0
        external_pts = min(
            25,
            cite_pts + venue_pts + kind_pts + topic_pts + (2 if method_hit else 0),
        )
        importance = min(
            100,
            int(round(ai_score * 0.75 + external_pts + fulltext_bonus)),
        )
    else:
        # Unreviewed papers are capped at 55 so they never outrank genuinely AI-verified high-value papers
        importance = min(
            55,
            int(
                round(
                    22
                    + cite_pts * 1.1
                    + venue_pts
                    + kind_pts
                    + topic_pts
                    + (3 if method_hit else 0)
                    + (2 if work["tags"] else 0)
                )
            ),
        )

    if (ai_info and (ai_info.get("quality") or importance >= 78)) or cites >= 150:
        tier = "must_read"
    elif cites >= 50:
        tier = "classic"
    elif ai_score is not None and (importance >= 64 or ai_score >= 70):
        tier = "high"
    else:
        tier = "standard"

    signals = []
    if ai_info and ai_info.get("quality"):
        signals.append(f"{ai_info['quality']} · AI {ai_info['score']}")
    elif ai_score is not None:
        signals.append(f"AI {ai_score} 分")
    else:
        signals.append("待 AI 总结")
    if cites >= 10:
        signals.append(f"被引 {cites}")
    if core_venue:
        signals.append("核心期刊/会议")
    if topic_kw_hits > 0 and len(signals) < 3:
        signals.append("主题高匹配")
    elif method_hit and len(signals) < 3:
        signals.append("重点方法")

    work["citations"] = cites
    work["concepts"] = concepts[:6]
    work["importance"] = importance
    work["relevance"] = relevance
    work["tier"] = tier
    work["signals"] = signals[:3]
    work["method_hit"] = method_hit
    work["core_venue"] = core_venue
    return work


def getlibrary(db, pid=0, topic_id=0):
    reviews = analysis.overview(db)
    profile = dp.get_profile(db)
    project_words = _project_word_bag(db, pid)
    core_venues_norm = [norm(v) for v in profile.get("core_venues", []) if norm(v)]
    method_norms = [norm(m) for m in profile.get("method_keywords", []) if norm(m)]
    topic_kw_norms = []
    topic_venues_norm = []
    if topic_id and topic_id > 0:
        trow = db.execute(
            "select keywords_json, venues_json from feed where id=?", (topic_id,)
        ).fetchone()
        if trow:
            topic_kw_norms = [norm(x) for x in _parse_json_list(trow["keywords_json"]) if norm(x)]
            topic_venues_norm = [norm(x) for x in _parse_json_list(trow["venues_json"]) if norm(x)]

    notes = {
        r[0]: dict(content=r[1], updated=r[2])
        for r in db.execute("select work_id, content, updated from paper_note").fetchall()
    }
    items = {
        r["id"]: dict(
            r,
            versions=[],
            tags=[],
            note=(notes.get(r["id"]) or {}).get("content", ""),
            note_updated=(notes.get(r["id"]) or {}).get("updated", ""),
        )
        for r in rows(
            db,
            "select w.id,w.title,p.fav,p.state from work w join personal p on p.work_id=w.id where merged_into is null",
        )
    }
    cached_pdfs = {
        r[0]: int(r[1] or 0)
        for r in db.execute("select edition_id, page_count from paper_pdf").fetchall()
    }
    for e in rows(
        db,
        """select e.*,d.authors,d.abstract,d.provider,d.pdf,
        coalesce(d.citations,0) citations,
        coalesce(d.concepts_json,'[]') concepts_json,
        coalesce(d.references_json,'[]') references_json
        from edition e join details d on d.id=e.id order by
        case when kind in ('journal','conference') then 1 else 0 end desc,
        coalesce(d.citations,0) desc, public_date desc, e.id desc""",
    ):
        if e["work_id"] not in items:
            continue
        e["authors"] = json.loads(e["authors"] or "[]")
        e["concepts"] = json.loads(e.pop("concepts_json", "[]") or "[]")
        e["references_count"] = len(json.loads(e.pop("references_json", "[]") or "[]"))
        e["has_cached_pdf"] = e["id"] in cached_pdfs
        e["cached_pdf_pages"] = cached_pdfs.get(e["id"], 0)
        e["ai"] = reviews.get(e["id"])
        items[e["work_id"]]["versions"].append(e)
    for r in rows(db, "select * from tags"):
        if r["work_id"] in items:
            items[r["work_id"]]["tags"].append(r["feed_id"])

    valid = []
    for w in items.values():
        if not w["versions"]:
            continue
        valid.append(
            _enrich_work(
                w,
                profile,
                project_words,
                core_venues_norm,
                method_norms,
                topic_kw_norms,
                topic_venues_norm,
            )
        )
    return sorted(
        valid, key=lambda i: (i["versions"][0]["public_date"] or "", i["id"]), reverse=True
    )


def query_papers(
    db,
    q="",
    topic=0,
    tier="all",
    state="all",
    kind="all",
    pdf="all",
    sort="importance",
    pid=0,
    offset=0,
    limit=30,
):
    all_items = getlibrary(db, pid=pid, topic_id=topic if topic > 0 else 0)
    topic_scope = set(descendant_topic_ids(db, topic)) if topic > 0 else set()
    q = (q or "").strip()
    if q:
        matched_ids = set()
        if len(q) >= 3:
            pat = '"' + q.replace('"', '""') + '"'
            try:
                matched_ids = {
                    r[0]
                    for r in db.execute(
                        "select work_id from paper_search where paper_search match ?",
                        (pat,),
                    )
                }
            except Exception:
                matched_ids = set()
        ql = q.lower()
        all_items = [
            w
            for w in all_items
            if w["id"] in matched_ids
            or ql in w["title"].lower()
            or ql in (w.get("note") or "").lower()
            or any(
                ql in (e.get("venue") or "").lower()
                or ql in (e.get("edition_key") or "").lower()
                or ql in " ".join(e.get("authors") or []).lower()
                or ql in (e.get("abstract") or "").lower()
                or ql in ((e.get("ai") or {}).get("summary") or "").lower()
                for e in w["versions"]
            )
        ]

    # Counts scoped by current topic if selected, else global
    scoped_items = [
        w
        for w in all_items
        if (not topic)
        or (topic == -1 and not w["tags"])
        or (topic > 0 and bool(topic_scope.intersection(w["tags"])))
    ]

    def has_pdf(w):
        return any(e.get("has_cached_pdf") for e in w["versions"])

    counts = dict(
        all=len(scoped_items),
        must_read=sum(1 for w in scoped_items if w["tier"] == "must_read"),
        high=sum(1 for w in scoped_items if w["tier"] in ("must_read", "high")),
        classic=sum(1 for w in scoped_items if w["citations"] >= 20),
        reviewed=sum(1 for w in scoped_items if w["versions"][0].get("ai")),
        unreviewed=sum(1 for w in scoped_items if not w["versions"][0].get("ai")),
        unread=sum(1 for w in scoped_items if w["state"] == "未读"),
        fav=sum(1 for w in scoped_items if w["fav"]),
        downloaded=sum(1 for w in scoped_items if has_pdf(w)),
        undownloaded=sum(1 for w in scoped_items if not has_pdf(w)),
        review_dup=sum(
            1 for w in scoped_items if any(e["status"] == "review" for e in w["versions"])
        ),
    )

    def keep(w):
        v = w["versions"][0]
        if tier == "must_read" and w["tier"] != "must_read":
            return False
        if tier == "high" and w["tier"] not in ("must_read", "high"):
            return False
        if tier == "classic" and w["citations"] < 20:
            return False
        if tier == "reviewed" and not v.get("ai"):
            return False
        if tier == "unreviewed" and v.get("ai"):
            return False
        if tier == "unread" and w["state"] != "未读":
            return False
        if tier == "fav" and not w["fav"]:
            return False
        if tier == "downloaded" and not has_pdf(w):
            return False
        if tier == "undownloaded" and has_pdf(w):
            return False
        if tier == "review_dup" and not any(
            e["status"] == "review" for e in w["versions"]
        ):
            return False
        if pdf == "downloaded" and not has_pdf(w):
            return False
        if pdf == "undownloaded" and has_pdf(w):
            return False
        if state != "all" and w["state"] != state:
            return False
        if kind == "formal" and v["kind"] not in FORMAL:
            return False
        if kind == "preprint" and v["kind"] != "preprint":
            return False
        return True

    filtered = [w for w in scoped_items if keep(w)]
    if sort == "importance":
        filtered.sort(
            key=lambda w: (
                w["importance"],
                w["citations"],
                w["versions"][0]["public_date"] or "",
            ),
            reverse=True,
        )
    elif sort == "score":
        filtered.sort(
            key=lambda w: (
                (w["versions"][0].get("ai") or {}).get("score", -1),
                w["importance"],
            ),
            reverse=True,
        )
    elif sort == "citations":
        filtered.sort(
            key=lambda w: (w["citations"], w["importance"]), reverse=True
        )
    elif sort == "relevance":
        filtered.sort(
            key=lambda w: (w["relevance"], w["importance"]), reverse=True
        )
    else:
        filtered.sort(
            key=lambda w: (w["versions"][0]["public_date"] or "", w["importance"]),
            reverse=True,
        )

    total = len(filtered)
    page = filtered[offset : offset + limit]
    compact = []
    for w in page:
        v = w["versions"][0]
        compact.append(
            dict(
                id=w["id"],
                title=w["title"],
                fav=w["fav"],
                state=w["state"],
                tags=w["tags"],
                citations=w["citations"],
                concepts=w["concepts"],
                importance=w["importance"],
                relevance=w["relevance"],
                tier=w["tier"],
                signals=w["signals"],
                core_venue=w["core_venue"],
                method_hit=w["method_hit"],
                version_count=len(w["versions"]),
                primary=dict(
                    id=v["id"],
                    kind=v["kind"],
                    edition_key=v["edition_key"],
                    public_date=v["public_date"],
                    venue=v["venue"],
                    provider=v["provider"],
                    url=v["url"],
                    pdf=v["pdf"],
                    status=v["status"],
                    authors=v["authors"][:6],
                    author_count=len(v["authors"]),
                    abstract_preview=(v.get("abstract") or "")[:280],
                    has_abstract=len((v.get("abstract") or "").strip()) >= 100,
                    has_cached_pdf=has_pdf(w),
                    cached_pdf_pages=int(
                        v.get("cached_pdf_pages")
                        or next(
                            (e.get("cached_pdf_pages") for e in w["versions"] if e.get("has_cached_pdf")),
                            0,
                        )
                        or 0
                    ),
                    ai=v.get("ai"),
                ),
            )
        )
    return dict(total=total, offset=offset, limit=limit, counts=counts, items=compact)


def get_paper_detail(db, wid, pid=0):
    items = getlibrary(db, pid=pid)
    work = next((w for w in items if w["id"] == wid), None)
    if not work:
        raise ValueError("论文不存在或已合并")
    eids = [v["id"] for v in work["versions"]]
    readings = rows(
        db,
        """select r.*, p.name project_name, e.edition_key from reading r
        join project p on p.id=r.project_id join edition e on e.id=r.edition_id
        where r.edition_id in ({}) order by r.id desc""".format(
            ",".join("?" for _ in eids)
        ),
        *eids,
    )
    work["readings"] = readings
    return work


def get_briefing(db, pid=0):
    profile = dp.get_profile(db)
    projects = rows(db, "select * from project where not archived order by id desc")
    active_project = next((p for p in projects if p["id"] == pid), None) or (
        projects[0] if projects else None
    )
    active_pid = active_project["id"] if active_project else 0
    papers = getlibrary(db, pid=active_pid)
    by_imp = sorted(
        papers,
        key=lambda w: (w["importance"], w["citations"], w["versions"][0]["public_date"] or ""),
        reverse=True,
    )
    must_read = []
    for w in by_imp[:6]:
        v = w["versions"][0]
        must_read.append(
            dict(
                id=w["id"],
                edition_id=v["id"],
                title=w["title"],
                venue=v["venue"] or v["provider"],
                public_date=v["public_date"],
                kind=v["kind"],
                authors=v["authors"][:4],
                citations=w["citations"],
                importance=w["importance"],
                relevance=w["relevance"],
                tier=w["tier"],
                signals=w["signals"],
                summary=(v.get("ai") or {}).get("summary") or (v.get("abstract") or "")[:220],
                ai=v.get("ai"),
                fav=w["fav"],
                state=w["state"],
                tags=w["tags"],
            )
        )
    classics = sorted(
        [w for w in papers if w["citations"] > 0],
        key=lambda w: (w["citations"], w["importance"]),
        reverse=True,
    )[:5]
    classics_out = [
        dict(
            id=w["id"],
            edition_id=w["versions"][0]["id"],
            title=w["title"],
            venue=w["versions"][0]["venue"] or w["versions"][0]["provider"],
            public_date=w["versions"][0]["public_date"],
            citations=w["citations"],
            importance=w["importance"],
            ai=w["versions"][0].get("ai"),
        )
        for w in classics
    ]
    inbox_rows = rows(
        db,
        """select e.*, i.route, i.visible_at, i.read_at, w.title
        from event e join inbox i on e.id=i.event_id join work w on w.id=e.work_id
        where i.visible_at not in ('pending','skipped')
        order by (i.read_at is null) desc, i.visible_at desc limit 10""",
    )
    for r in inbox_rows:
        r["reasons_list"] = json.loads(r["reasons"] or "[]")
    latest_syn = None
    syn_row = db.execute(
        "select * from synthesis where (?=0 or project_id=? or project_id is null) order by id desc limit 1",
        (active_pid, active_pid),
    ).fetchone()
    if syn_row:
        latest_syn = dict(syn_row)
        latest_syn["data"] = json.loads(latest_syn["data"])
        latest_syn["paper_ids"] = json.loads(latest_syn["paper_ids"])
    pending = db.execute(
        "select count(*) from inbox where visible_at='pending'"
    ).fetchone()[0]
    unread = db.execute(
        "select count(*) from inbox where read_at is null and visible_at not in ('pending','skipped')"
    ).fetchone()[0]
    return dict(
        profile=profile,
        active_project=active_project,
        must_read=must_read,
        classics=classics_out,
        inbox=inbox_rows,
        latest_synthesis=latest_syn,
        stats=dict(
            total_papers=len(papers),
            reviewed_papers=sum(1 for w in papers if w["versions"][0].get("ai")),
            must_read_count=sum(1 for w in papers if w["tier"] == "must_read"),
            classic_count=sum(1 for w in papers if w["citations"] >= 20),
            fav_count=sum(1 for w in papers if w["fav"]),
            unread_inbox=unread,
            pending_digest=pending,
        ),
    )


def run_source(provider, feeds, watch, cfg, force, query, target_topic_id=0):
    today = dt.date.today()
    found = set()
    with database() as db:
        domain = dp.get_profile(db)
    direct_ingest = domain.get("ingest_mode", "direct") == "direct"
    for f in feeds:
        q = query or f["query"]
        if not q.strip():
            continue
        if (
            doi(q).startswith("10.")
            and provider != "Crossref"
            or q.lower().startswith("arxiv:")
            and provider != "arXiv"
        ):
            continue
        key = provider + " · " + f["name"]
        with database() as db:
            state = db.execute("select * from sync where key=?", (key,)).fetchone()
            cp = db.execute(
                "select completed_until from checkpoint where source=? and query_fingerprint=?",
                (provider, q),
            ).fetchone()
        if not force and state and state["next_at"] > now():
            continue
        status["current"] = key
        baseline = not cp or bool(query)
        start = (
            str(today - dt.timedelta(days=730))
            if baseline
            else str(dt.date.fromisoformat(cp[0]) - dt.timedelta(days=3))
        )
        stop = str(today)
        cursor = ""
        if not query and state and state["cursor"]:
            start, stop, cursor = state["start"], state["stop"], state["cursor"]
        count = 0
        error = ""
        try:
            for page in range(4):
                data, nxt = fetch(provider, q, start, stop, cursor, baseline)
                with database() as db:
                    db.execute("BEGIN IMMEDIATE")
                    for item in data:
                        if not query and not match(item, f, domain):
                            continue
                        if query and not (
                            doi(q).startswith("10.")
                            or q.lower().startswith("arxiv:")
                            or match(item, {"id": 100, "query": q}, domain)
                        ):
                            continue
                        pool = rows(db, "select * from feed") if query else feeds
                        tags = [t for t in pool if t["id"] and t.get("query") and match(item, t, domain)]
                        if target_topic_id and not any(t["id"] == target_topic_id for t in tags):
                            trow = db.execute(
                                "select * from feed where id=?", (target_topic_id,)
                            ).fetchone()
                            if trow:
                                tags.append(dict(trow))
                        fresh = item["date"] >= str(today - dt.timedelta(days=7))
                        recent = item["date"] >= str(
                            dt.date.fromisoformat(start) - dt.timedelta(days=14)
                        )
                        wid = screening.stage(
                            db,
                            item,
                            provider,
                            tags,
                            not query and (fresh or not baseline and recent),
                            query,
                            direct=direct_ingest,
                        )
                        if wid:
                            found.add(wid)
                        count += 1
                if (
                    baseline
                    or not nxt
                    or (
                        provider == "Crossref"
                        and data
                        and not any(match(x, f, domain) for x in data)
                    )
                ):
                    cursor = ""
                    break
                cursor = nxt
                time.sleep(1)
        except Exception as e:
            error = str(e)[:170]
            status["errors"].append(key + " · " + error)
            if "HTTP 400" in error:
                cursor = ""
        if not query:
            delay = (
                dt.timedelta(minutes=30)
                if error
                else (
                    dt.timedelta(minutes=5)
                    if cursor
                    else dt.timedelta(hours=cfg["priority"] if watch else cfg["period"])
                )
            )
            with database() as db:
                db.execute(
                    "insert or replace into sync values(?,?,?,?,?,?,?,?)",
                    (
                        key,
                        now(),
                        error,
                        count,
                        (dt.datetime.now() + delay).isoformat(),
                        start,
                        stop,
                        cursor,
                    ),
                )
                if not error and not cursor:
                    db.execute(
                        "insert or replace into checkpoint values(?,?,?)",
                        (provider, q, stop),
                    )
        if provider == "Crossref":
            time.sleep(0.7)
    return found


def get_automation_config(db):
    row = db.execute("select * from automation_config where id=1").fetchone()
    cfg = (
        dict(row)
        if row
        else dict(
            id=1,
            daily_enabled=1,
            daily_hour=8,
            sync_trackers=1,
            auto_download_oa=1,
            auto_summarize=1,
            proxy_prefix="",
            last_daily_run="",
            updated="",
        )
    )
    total_papers = db.execute(
        "select count(*) from work where merged_into is null"
    ).fetchone()[0]
    reviewed_papers = db.execute(
        """select count(distinct e.work_id) from edition e
        join assessment a on a.edition_id=e.id
        join work w on w.id=e.work_id
        where w.merged_into is null and a.kind='review'"""
    ).fetchone()[0]
    cached_pdfs = db.execute(
        """select count(distinct e.work_id) from paper_pdf pp
        join edition e on e.id=pp.edition_id
        join work w on w.id=e.work_id
        where w.merged_into is null"""
    ).fetchone()[0]
    cfg["stats"] = dict(
        total_papers=total_papers,
        reviewed_papers=reviewed_papers,
        unreviewed_papers=max(0, total_papers - reviewed_papers),
        cached_pdfs=cached_pdfs,
    )
    return cfg


def save_automation_config(db, b):
    cur = get_automation_config(db)
    daily_enabled = int(bool(b.get("daily_enabled", cur["daily_enabled"])))
    daily_hour = int(b.get("daily_hour", cur["daily_hour"]))
    if not (0 <= daily_hour <= 23):
        raise ValueError("每日更新时间需在 0–23 点之间")
    sync_trackers = int(bool(b.get("sync_trackers", cur["sync_trackers"])))
    auto_download_oa = int(bool(b.get("auto_download_oa", cur["auto_download_oa"])))
    auto_summarize = int(bool(b.get("auto_summarize", cur["auto_summarize"])))
    proxy_prefix = str(b.get("proxy_prefix", cur["proxy_prefix"])).strip()
    if proxy_prefix and not proxy_prefix.startswith(("http://", "https://")):
        raise ValueError("高校代理前缀请以 http:// 或 https:// 开头")
    db.execute(
        """INSERT INTO automation_config(
            id, daily_enabled, daily_hour, sync_trackers, auto_download_oa, auto_summarize, proxy_prefix, last_daily_run, updated
        ) VALUES(1,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET
            daily_enabled=excluded.daily_enabled,
            daily_hour=excluded.daily_hour,
            sync_trackers=excluded.sync_trackers,
            auto_download_oa=excluded.auto_download_oa,
            auto_summarize=excluded.auto_summarize,
            proxy_prefix=excluded.proxy_prefix,
            updated=excluded.updated""",
        (
            daily_enabled,
            daily_hour,
            sync_trackers,
            auto_download_oa,
            auto_summarize,
            proxy_prefix,
            cur.get("last_daily_run", ""),
            now(),
        ),
    )
    db.execute("update ai_settings set enabled=? where id=1", (auto_summarize,))
    return get_automation_config(db)


def run(force=False, query="", mode="normal", topic_id=0):
    from concurrent.futures import ThreadPoolExecutor

    try:
        with database() as db:
            if topic_id and not query:
                ids = descendant_topic_ids(db, topic_id)
                if ids:
                    ph = ",".join("?" for _ in ids)
                    feeds = rows(
                        db,
                        f"select * from feed where id in ({ph}) and trim(query)<>''",
                        *ids,
                    )
                else:
                    feeds = []
            else:
                feeds = rows(db, "select * from feed where enabled=1 and trim(query)<>''")
            watch = rows(db, "select * from watch")
            cfg = db.execute("select * from pref").fetchone()
            domain = dp.get_profile(db)
            target_feed = (
                db.execute("select * from feed where id=?", (topic_id,)).fetchone()
                if topic_id
                else None
            )
        found = set()
        if mode == "classics":
            q = (
                query.strip()
                or (target_feed["query"].strip() if target_feed and target_feed["query"] else "")
                or (feeds[0]["query"] if feeds else domain["name"])
            )
            status["current"] = f"OpenAlex 经典高引回溯 · {q}"
            items = fetch_classics(q, limit=40)
            with database() as db:
                db.execute("BEGIN IMMEDIATE")
                all_feeds = rows(db, "select * from feed where trim(query)<>''")
                for item in items:
                    tags = [t for t in all_feeds if t["id"] and match(item, t, domain)]
                    if target_feed and not any(t["id"] == target_feed["id"] for t in tags):
                        tags.append(dict(target_feed))
                    wid = store(db, item, "OpenAlex", tags, watch, False)
                    if wid:
                        found.add(wid)
        else:
            if query:
                feeds = [dict(id=0, name="手动检索", query=query)]
            with ThreadPoolExecutor(max_workers=3) as pool:
                tasks = [
                    pool.submit(
                        run_source, p, feeds, watch, cfg, force, query, topic_id
                    )
                    for p in PROVIDERS
                ]
                for task in tasks:
                    found.update(task.result())
        if mode == "daily":
            import trackers

            with database() as db:
                auto_cfg = get_automation_config(db)
                tlist = (
                    trackers.list_trackers(db) if auto_cfg["sync_trackers"] else []
                )
            for tr in tlist:
                status["current"] = f"刷新关注动态 · {tr['name']}"
                try:
                    trackers.refresh_tracker(tr["id"])
                except Exception:
                    pass
            with database() as db:
                db.execute(
                    "update automation_config set last_daily_run=?, updated=? where id=1",
                    (now(), now()),
                )
        with database() as db:
            digest(db)
            auto_cfg = get_automation_config(db)
        status.update(result=sorted(found.union(status["result"])), last=now())
        if auto_cfg.get("auto_summarize"):
            import backfill

            backfill.auto_enqueue_if_needed()
        screening.changed()
    except Exception as e:
        status["errors"].append(str(e)[:200])
    finally:
        status.update(running=False, current="")
        lock.release()


def launch(force=False, query="", mode="normal", topic_id=0):
    if not lock.acquire(False):
        return False
    status.update(
        running=True,
        current="准备每日全量更新" if mode == "daily" else "准备检索",
        errors=[],
        result=[],
        query=query,
        mode=mode,
        topic_id=topic_id,
    )
    threading.Thread(
        target=run, args=(force, query, mode, topic_id), daemon=True
    ).start()
    return True


def scheduler(stop):
    while not stop.is_set():
        trigger_daily = False
        due = False
        with database() as db:
            digest(db)
            if db.total_changes:
                status["last"] = now()
            auto_cfg = get_automation_config(db)
            today_str = dt.date.today().isoformat()
            cur_hour = dt.datetime.now().hour
            if (
                auto_cfg["daily_enabled"]
                and cur_hour >= int(auto_cfg["daily_hour"])
                and (auto_cfg["last_daily_run"] or "")[:10] < today_str
            ):
                trigger_daily = True
            else:
                due = any(
                    not db.execute(
                        "select 1 from sync where key=? and next_at>?",
                        (p + " · " + r["name"], now()),
                    ).fetchone()
                    for r in rows(db, "select * from feed where enabled=1 and trim(query)<>''")
                    for p in PROVIDERS
                )
        if trigger_daily:
            launch(force=True, query="", mode="daily")
        elif due:
            launch()
        stop.wait(60)
