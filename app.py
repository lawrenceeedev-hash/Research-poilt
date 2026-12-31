import secrets
import sqlite3
import threading
import os
import json
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import Response
from starlette.middleware.trustedhost import TrustedHostMiddleware
from db import *
from local import capture, scan, watch_sources, changes
import domain_profiles as dp
import providers
import trackers
import paper_reader as reader
import library as lib
import screening
import analysis_engine as engine
from model_api import Problem


@asynccontextmanager
async def lifespan(app):
    init()
    stop = threading.Event()
    if not os.getenv("RP_TEST"):
        threading.Thread(target=lib.scheduler, args=(stop,), daemon=True).start()
        threading.Thread(target=watch_sources, args=(stop,), daemon=True).start()
    if not os.getenv("RP_TEST") or os.getenv("RP_TEST_WORKER"):
        threading.Thread(target=screening.worker, args=(stop,), daemon=True).start()
    yield
    stop.set()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"]
)


@app.middleware("http")
async def private(request: Request, call_next):
    if request.url.path.startswith("/api/") and (
        request.headers.get("x-pilot") != "1"
        or request.headers.get("origin", str(request.base_url).rstrip("/"))
        != str(request.base_url).rstrip("/")
    ):
        return Response(status_code=403)
    res = await call_next(request)
    res.headers.update(
        {
            "X-Frame-Options": "DENY",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
        }
    )
    return res


@app.get("/api/status")
def status():
    return dict(lib.status, changes=changes.copy(), aiRevision=screening.generation)


@app.get("/api/ai")
def ai_state():
    return screening.summary()


@app.get("/api/review/{eid}")
def reports(eid: int, pid: int = 0):
    return engine.history(eid, pid)


@app.post("/api/ai")
def analyze(b: dict):
    try:
        return screening.run(b)
    except Problem as e:
        raise HTTPException(400, str(e)) from None
    except Exception:
        raise HTTPException(400, "无法完成，请核对配置、文件格式和输入内容") from None


@app.get("/api/profile")
def get_profile():
    with database() as db:
        return dict(profile=dp.get_profile(db), presets=dp.list_presets())


@app.post("/api/profile")
def update_profile(b: dict):
    try:
        with database() as db:
            prof = dp.save_profile(db, b)
            feeds = rows(db, "select * from feed")
        screening.changed()
        return dict(profile=prof, feeds=feeds)
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.get("/api/bootstrap")
def bootstrap():
    with database() as db:
        return dict(
            profile=dp.get_profile(db),
            presets=dp.list_presets(),
            topics=lib.list_topics(db),
            agent_config=reader.get_agent_config(db),
            automation=lib.get_automation_config(db),
            projects=rows(
                db, "select * from project where not archived order by id desc"
            ),
            archived=rows(db, "select id,name from project where archived"),
            feeds=rows(db, "select * from feed"),
            watch=rows(db, "select * from watch"),
            pref=dict(db.execute("select * from pref").fetchone()),
            sync=rows(db, "select * from sync order by key"),
            inbox=rows(
                db,
                "select event.*, inbox.route, inbox.visible_at, inbox.read_at, work.title from event join inbox on event.id=inbox.event_id join work on work.id=event.work_id where visible_at not in ('pending','skipped') order by visible_at desc",
            ),
            pending=db.execute(
                "select count(*) from inbox where visible_at='pending'"
            ).fetchone()[0],
            home=str(HOME),
        )


@app.get("/api/agent-config")
def get_agent_cfg():
    with database() as db:
        return reader.get_agent_config(db)


@app.get("/api/automation")
def get_automation():
    with database() as db:
        return lib.get_automation_config(db)


@app.post("/api/automation")
def post_automation(b: dict):
    try:
        with database() as db:
            cfg = lib.save_automation_config(db, b)
        screening.changed()
        return cfg
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.post("/api/daily-run")
def trigger_daily_run():
    if not lib.launch(force=True, query="", mode="daily"):
        raise HTTPException(400, "已有同步任务正在运行，请稍后")
    return dict(started=True)


@app.post("/api/agent-config")
def post_agent_cfg(b: dict):
    try:
        with database() as db:
            return reader.save_agent_config(db, b)
    except Problem as e:
        raise HTTPException(400, str(e)) from None
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.get("/api/reader/pdf/{eid}")
def reader_pdf_status(eid: int):
    return reader.get_pdf_info(eid)


@app.post("/api/reader/pdf")
def reader_pdf_prepare(b: dict):
    try:
        return reader.prepare_pdf(
            int(b["edition_id"]),
            local_path=str(b.get("local_path") or ""),
            force_download=bool(b.get("force_download")),
        )
    except Problem as e:
        raise HTTPException(400, str(e)) from None
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.post("/api/reader/pdf/open")
def reader_pdf_open(b: dict):
    try:
        return reader.open_local_pdf(
            edition_id=int(b.get("edition_id") or 0),
            work_id=int(b.get("work_id") or 0),
            action=str(b.get("action") or "open"),
        )
    except Problem as e:
        raise HTTPException(400, str(e)) from None
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.get("/api/reader/chat/{wid}")
def reader_chat_list(wid: int):
    return reader.list_chat(wid)


@app.post("/api/reader/chat")
def reader_chat_post(b: dict):
    try:
        if b.get("op") == "clear":
            reader.clear_chat(int(b["work_id"]))
            return dict(messages=[])
        return reader.ask_agent(b)
    except Problem as e:
        raise HTTPException(400, str(e)) from None
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.post("/api/reader/translate")
def reader_translate_post(b: dict):
    try:
        return reader.translate_text(b)
    except Problem as e:
        raise HTTPException(400, str(e)) from None
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.get("/api/topics")
def get_topics():
    with database() as db:
        return lib.list_topics(db)


@app.post("/api/topics")
def post_topic(b: dict):
    try:
        op = b.get("op", "save")
        with database() as db:
            if op == "delete":
                lib.delete_topic(db, b["id"])
                return dict(ok=True, topics=lib.list_topics(db))
            tid = lib.save_topic(db, b)
            return dict(id=tid, topics=lib.list_topics(db))
    except sqlite3.IntegrityError:
        raise HTTPException(409, "已存在同名主题") from None
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.post("/api/paper/topics")
def update_paper_topics(b: dict):
    try:
        with database() as db:
            tags = lib.set_paper_topics(db, b["work_id"], b.get("topic_ids", []))
        return dict(work_id=int(b["work_id"]), tags=tags)
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.post("/api/paper/note")
def update_paper_note(b: dict):
    try:
        with database() as db:
            lib.save_paper_note(
                db,
                b["work_id"],
                content=b.get("content"),
                state=b.get("state"),
                fav=b.get("fav"),
            )
        return dict(ok=True)
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.get("/api/trackers")
def get_trackers(topic: int = 0, tracker_id: int = 0, limit: int = 60):
    with database() as db:
        feed_ids = lib.descendant_topic_ids(db, topic) if topic > 0 else None
        return dict(
            trackers=trackers.list_trackers(db, feed_ids=feed_ids),
            items=trackers.list_items(
                db, feed_ids=feed_ids, tracker_id=tracker_id, limit=limit
            ),
        )


@app.post("/api/trackers")
def post_trackers(b: dict):
    try:
        op = b.get("op", "create")
        if op == "refresh":
            tid = int(b.get("id") or 0)
            if tid:
                res = trackers.refresh_tracker(tid)
                screening.changed()
                return res
            topic = int(b.get("topic") or 0)
            with database() as db:
                fids = lib.descendant_topic_ids(db, topic) if topic > 0 else None
                tlist = trackers.list_trackers(db, feed_ids=fids)
            results = [trackers.refresh_tracker(t["id"]) for t in tlist]
            screening.changed()
            return dict(refreshed=len(results), results=results)
        with database() as db:
            if op == "create":
                row = trackers.create_tracker(db, b)
                tid = row["id"]
            elif op == "update":
                tid = int(b["id"])
                trackers.update_tracker(db, tid, b)
            elif op == "delete":
                trackers.delete_tracker(db, b["id"])
                return dict(ok=True)
            elif op == "read":
                topic = int(b.get("topic") or 0)
                fids = lib.descendant_topic_ids(db, topic) if topic > 0 else None
                trackers.mark_read(
                    db,
                    item_id=b.get("item_id"),
                    tracker_id=b.get("tracker_id"),
                    feed_ids=fids,
                )
                return dict(ok=True)
            else:
                raise ValueError("未知动态追踪操作")
        if op == "create" and b.get("fetch_now", True):
            res = trackers.refresh_tracker(tid)
            return dict(id=tid, refresh=res)
        return dict(id=tid)
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.post("/api/trackers/import")
def import_tracker_paper(b: dict):
    try:
        item_id = int(b["item_id"])
        topic_id = int(b.get("topic_id") or 0)
        with database() as db:
            row = db.execute(
                """select i.payload_json, t.feed_id from tracker_item i
                join topic_tracker t on t.id=i.tracker_id where i.id=?""",
                (item_id,),
            ).fetchone()
            if not row:
                raise ValueError("未找到该动态记录")
            paper = json.loads(row["payload_json"] or "{}")
            if not paper.get("title") or not paper.get("key"):
                raise ValueError("该动态不包含可导入的标准论文元数据")
            tid = topic_id or row["feed_id"] or 0
            feeds = []
            if tid:
                frow = db.execute("select * from feed where id=?", (tid,)).fetchone()
                if frow:
                    feeds.append(dict(frow))
            watch = rows(db, "select * from watch")
            wid = lib.store(db, paper, "OpenAlex", feeds, watch, False)
            db.execute("update tracker_item set is_read=1 where id=?", (item_id,))
        screening.changed()
        return dict(work_id=wid)
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.get("/api/papers")
def list_papers(
    q: str = "",
    topic: int = 0,
    tier: str = "all",
    state: str = "all",
    kind: str = "all",
    pdf: str = "all",
    sort: str = "importance",
    pid: int = 0,
    offset: int = 0,
    limit: int = 30,
):
    with database() as db:
        return lib.query_papers(
            db,
            q=q,
            topic=topic,
            tier=tier,
            state=state,
            kind=kind,
            pdf=pdf,
            sort=sort,
            pid=pid,
            offset=max(0, offset),
            limit=min(max(1, limit), 100),
        )


@app.get("/api/paper/{wid}")
def get_paper(wid: int, pid: int = 0):
    try:
        with database() as db:
            return lib.get_paper_detail(db, wid, pid=pid)
    except Exception as e:
        raise HTTPException(404, str(e)) from None


@app.get("/api/briefing")
def briefing(pid: int = 0):
    with database() as db:
        return lib.get_briefing(db, pid=pid)


@app.get("/api/citations/{eid}")
def citations_graph(eid: int):
    try:
        with database() as db:
            row = db.execute(
                "select e.edition_key, d.ids from edition e join details d on d.id=e.id where e.id=?",
                (eid,),
            ).fetchone()
            if not row:
                raise ValueError("未找到论文版本")
            ids = json.loads(row["ids"] or "[]")
            ekey = row["edition_key"]
        graph = providers.fetch_citation_graph(ekey, ids=ids)
        with database() as db:
            db.execute(
                """update details set citations=max(citations, ?),
                references_json=case when ?<>'[]' then ? else references_json end,
                cited_updated=? where id=?""",
                (
                    graph["citations"],
                    dump(graph["raw_references"][:40]),
                    dump(graph["raw_references"][:40]),
                    now(),
                    eid,
                ),
            )
            existing_keys = {
                r[0]
                for r in db.execute("select external_id from work_identifier").fetchall()
            }
            for grp in ("references", "cited_by"):
                for item in graph[grp]:
                    item["in_library"] = any(
                        k in existing_keys for k in [item["key"], *item["ids"]]
                    )
        return dict(
            openalex_id=graph["openalex_id"],
            citations=graph["citations"],
            references=graph["references"],
            cited_by=graph["cited_by"],
        )
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.post("/api/citations/import")
def import_citation(b: dict):
    try:
        item = b.get("item")
        topic_id = int(b.get("topic_id") or 0)
        if not isinstance(item, dict) or not item.get("title") or not item.get("key"):
            raise ValueError("无效的论文记录")
        with database() as db:
            domain = dp.get_profile(db)
            feeds = rows(db, "select * from feed where enabled=1 and trim(query)<>''")
            tags = [f for f in feeds if providers.match(item, f, domain)]
            if topic_id and not any(t["id"] == topic_id for t in tags):
                trow = db.execute("select * from feed where id=?", (topic_id,)).fetchone()
                if trow:
                    tags.append(dict(trow))
            watch = rows(db, "select * from watch")
            wid = lib.store(db, item, "OpenAlex", tags, watch, False)
        screening.changed()
        return dict(work_id=wid)
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.get("/api/synthesis")
def get_synthesis(pid: int = 0):
    return engine.list_synthesis(pid)


@app.post("/api/synthesis")
def post_synthesis(b: dict):
    try:
        op = b.get("op", "run")
        if op == "preview":
            return engine.preview_synthesis(int(b.get("pid") or 0), b.get("work_ids") or [])
        if op == "run":
            res = engine.run_synthesis(b)
            screening.changed()
            return res
        if op == "delete":
            return engine.delete_synthesis(b["id"])
        raise Problem("未知综合分析操作")
    except Problem as e:
        raise HTTPException(400, str(e)) from None
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from None


@app.get("/api/all")
def all_data():
    with database() as db:
        return dict(
            profile=dp.get_profile(db),
            presets=dp.list_presets(),
            projects=rows(
                db, "select * from project where not archived order by id desc"
            ),
            archived=rows(db, "select id,name from project where archived"),
            feeds=rows(db, "select * from feed"),
            watch=rows(db, "select * from watch"),
            pref=dict(db.execute("select * from pref").fetchone()),
            sync=rows(db, "select * from sync order by key"),
            inbox=rows(
                db,
                "select * from event join inbox on event.id=inbox.event_id where visible_at not in ('pending','skipped') order by visible_at desc",
            ),
            pending=db.execute(
                "select count(*) from inbox where visible_at='pending'"
            ).fetchone()[0],
            papers=lib.getlibrary(db),
            home=str(HOME),
        )


def project_data(db, pid, q="", full=False):
    entries = rows(
        db,
        "select e.*,c.evidence_id from entry e left join citation c on e.id=c.entry_id where project_id=? order by e.id desc",
        pid,
    )
    snaps = rows(
        db,
        """select s.*, (select substr(excerpt,1,180) from evidence where snapshot_id=s.id order by id limit 1) preview
        from snapshot s where project_id=? order by id desc""",
        pid,
    )
    evidence = (
        rows(
            db,
            "select e.* from evidence e join snapshot s on s.id=e.snapshot_id where s.project_id=?",
            pid,
        )
        if full
        else []
    )
    if q:
        search = "search match ?" if len(q) >= 3 else "body like ?"
        pattern = '"' + q.replace('"', '""') + '"' if len(q) >= 3 else "%" + q + "%"
        evidence = rows(
            db,
            "select e.id,snapshot_id,anchor,substr(excerpt,max(1,instr(lower(excerpt),lower(?))-60),250) excerpt from search join evidence e on e.id=search.rowid join snapshot s on s.id=e.snapshot_id where project_id=? and "
            + search
            + " limit 80",
            q,
            pid,
            pattern,
        )
        ids = {e["snapshot_id"] for e in evidence}
        snaps = [
            s
            for s in snaps
            if s["id"] in ids
            or q.casefold() in (s["locator"] + s["revision"]).casefold()
        ]
        entries = [e for e in entries if q.casefold() in e["payload"].casefold()]
    return dict(
        sources=rows(db, "select * from source where project_id=?", pid),
        snapshots=snaps,
        entries=entries,
        relations=[
            dict(r, data=json.loads(r["data"]))
            for r in rows(
                db,
                """select a.id,a.edition_id,a.created,a.model,a.data,e.work_id,w.title from assessment a
          join edition e on a.edition_id=e.id join work w on w.id=e.work_id
          where a.project_id=? and a.kind='relation' order by a.id desc""",
                pid,
            )
        ],
        syntheses=engine.list_synthesis(pid),
        evidence=evidence,
        reading=rows(
            db,
            "select r.*,e.work_id,e.edition_key,w.title from reading r join edition e on r.edition_id=e.id join work w on w.id=e.work_id where project_id=? order by r.id desc",
            pid,
        ),
    )


@app.get("/api/project/{pid}")
def get_project(pid: int, q: str = "", export: str = ""):
    with database() as db:
        data = project_data(db, pid, q, bool(export))
        if not export:
            return data
        data["project"] = dict(
            db.execute("select * from project where id=?", (pid,)).fetchone()
        )
    raw = json.dumps(data, indent=2, ensure_ascii=False)
    if export == "md":
        raw = "# " + data["project"]["name"] + "\n\n" + data["project"]["goal"] + "\n\n"
        for e in data["entries"]:
            raw += f"## {e['kind']} · {e['state']} · v{e['revision']}\n\n{e['payload']}\n\n"
        for r in data["reading"]:
            raw += f"## {r['title']}\n\n{r['edition_key']} · {r['action']}\n\n{r['note']}\n\n"
        for r in data["relations"]:
            raw += f"## AI 关联分析 · {r['title']} · {r['model']}\n\n"
            for k in ["connection", "conflicts", "experiment"]:
                raw += r["data"][k] + "\n\n"
        for sy in data.get("syntheses") or []:
            raw += f"## AI 方向推演 · {sy['title']} · {sy['model']}\n\n{sy['data'].get('landscape','')}\n\n"
        for s in data["snapshots"]:
            raw += f"## {s['locator']} · {s['revision']}\n\n"
            for e in data["evidence"]:
                if e["snapshot_id"] == s["id"]:
                    raw += f"### {e['anchor']}\n\n{e['excerpt']}\n\n"
    return Response(raw, media_type="text/plain")


@app.get("/api/snapshot/{sid}")
def snapshot(sid: int):
    with database() as db:
        return rows(db, "select * from evidence where snapshot_id=? order by id", sid)


def run(op, b):
    pid = b.get("pid")
    if op == "scan":
        return scan(pid, b["path"], b["mode"], b.get("branch", ""), b.get("limit", 30))
    if op == "capture":
        return capture(pid, b["token"], b["selected"])
    if op == "sync":
        q = b.get("query", "").strip()
        mode = b.get("mode", "normal")
        topic_id = int(b.get("topic_id") or 0)
        if mode not in ("normal", "classics"):
            raise ValueError("未知检索模式")
        if len(q) > 160:
            raise ValueError("检索词过长")
        if not lib.launch(True, q, mode, topic_id=topic_id):
            raise ValueError("正在检索，请稍后重试")
        return True
    with database() as db:
        if op == "project":
            if not b["name"].strip():
                raise ValueError("请填写项目名称")
            if not pid:
                return db.execute(
                    "insert into project(name,goal) values(?,?)", (b["name"], b["goal"])
                ).lastrowid
            db.execute(
                "update project set name=?,goal=?,cloud_mode=? where id=?",
                (b["name"], b["goal"], b["cloud_mode"], pid),
            )
        elif op == "archive":
            db.execute(
                "update project set archived=? where id=?", (int(b["archived"]), pid)
            )
        elif op == "detach":
            db.execute("delete from source where project_id=? and id=?", (pid, b["id"]))
            changes.pop(str(b["id"]), None)
        elif op == "entry":
            if not b["payload"].strip():
                raise ValueError("请输入研究记录")
            row = db.execute(
                "select * from entry where id=? and project_id=?", (b.get("id"), pid)
            ).fetchone()
            key = row["identity_key"] if row else secrets.token_hex(12)
            n = row["revision"] + 1 if row else 1
            eid = db.execute(
                "insert into entry(project_id,kind,identity_key,revision,payload,state,created_at) values(?,?,?,?,?,?,?)",
                (
                    pid,
                    row["kind"] if row else b["kind"],
                    key,
                    n,
                    b["payload"],
                    b["state"],
                    now(),
                ),
            ).lastrowid
            if b.get("evidence_id"):
                db.execute(
                    "insert into citation values(?,?,'context')",
                    (eid, b["evidence_id"]),
                )
        elif op == "paper":
            if "fav" in b:
                db.execute(
                    "update personal set fav=? where work_id=?",
                    (int(b["fav"]), b["id"]),
                )
            if "state" in b:
                db.execute(
                    "update personal set state=? where work_id=?", (b["state"], b["id"])
                )
                if pid:
                    db.execute(
                        "insert into reading(project_id,edition_id,action,note,created_at) values(?,?,?,?,?)",
                        (pid, b["edition"], b["state"], b.get("note", ""), now()),
                    )
                if b["state"] != "未读":
                    db.execute(
                        "update inbox set visible_at='skipped' where visible_at='pending' and event_id in (select id from event where work_id=?)",
                        (b["id"],),
                    )
        elif op == "merge":
            lib.merge(db, b["keep"], b["id"])
        elif op == "distinct":
            db.execute(
                "update edition set status='active' where work_id=? and status='review'",
                (b["id"],),
            )
        elif op == "inbox":
            db.execute(
                'update inbox set read_at=? where event_id=coalesce(?,event_id) and visible_at not in ("pending","skipped")',
                (now(), b.get("id")),
            )
        elif op == "digest":
            lib.digest(db, True)
        elif op == "watch":
            if b.get("id"):
                db.execute("delete from watch where id=?", (b["id"],))
            elif b["term"].strip():
                db.execute(
                    "insert into watch(kind,term) values(?,?)",
                    (b["kind"], b["term"].strip()),
                )
            db.execute("update sync set next_at=''")
        elif op == "feed":
            if b.get("delete") and b.get("id"):
                db.execute("delete from tags where feed_id=?", (b["id"],))
                db.execute("delete from feed where id=?", (b["id"],))
            elif b.get("id"):
                db.execute("update feed set enabled=1-enabled where id=?", (b["id"],))
            elif b["name"].strip() and b["query"].strip():
                db.execute(
                    "insert into feed(name,query) values(?,?)",
                    (b["name"].strip(), b["query"].strip()),
                )
        elif op == "pref":
            values = [
                int(b[k]) for k in ("period", "priority", "weekday", "hour", "size")
            ]
            if not all(
                l <= v <= u
                for v, (l, u) in zip(
                    values, [(1, 168), (1, 168), (0, 6), (0, 23), (1, 50)]
                )
            ):
                raise ValueError("检查频率、数量或时间范围")
            db.execute(
                "update pref set period=?,priority=?,weekday=?,hour=?,size=?", values
            )
            db.execute("update sync set next_at=''")
        else:
            raise ValueError("未知操作")
    return True


@app.post("/api/{op}")
def action(op: str, b: dict):
    try:
        return run(op, b)
    except sqlite3.IntegrityError as e:
        raise HTTPException(409, "记录重复或关联无效，请刷新后检查。") from e
    except Exception as e:
        raise HTTPException(400, str(e)[:300]) from e
