"""Durable pre-library inbox. Checkpoints cover saved candidates, not API success."""

import json
import time
import threading
import secrets
import db
import model_api as api
import analysis_engine as engine
import backfill

worker_lock = threading.Lock()
signal = threading.Event()
generation = 0


def changed():
    global generation
    generation += 1
    signal.set()


def stage(con, item, provider, feeds, notify, query="", direct=False):
    import library

    if not item.get("title") or not item.get("key"):
        return None
    key = item["key"]
    known = con.execute(
        "select work_id from edition where edition_key=?", (key,)
    ).fetchone()
    if known or direct:
        wid = library.store(
            con, item, provider, feeds, db.rows(con, "select * from watch"), notify
        )
        if direct:
            changed()
        return wid
    row = con.execute("select * from candidate where key=?", (key,)).fetchone()
    records = json.loads(row["records"]) if row else {}
    old = records.get(provider, {})
    if len(old.get("item", {}).get("abstract", "")) > len(item["abstract"]):
        item = old["item"]
    records[provider] = dict(
        item=item,
        feeds=sorted({f["id"] for f in feeds} | set(old.get("feeds", []))),
        notify=notify or old.get("notify", False),
    )
    state = row["state"] if row else "queued"
    error = row["error"] if row else ""
    if state not in ("failed", "working"):
        state = (
            "queued"
            if any(len(r["item"]["abstract"].strip()) >= 100 for r in records.values())
            else "missing"
        )
        error = ""
    con.execute(
        """insert into candidate values(?,?,?,?,?,?,?) on conflict(key) do update set
      records=excluded.records,state=excluded.state,error=excluded.error,
      query=case when excluded.query<>'' then excluded.query else candidate.query end""",
        (key, item["title"], db.dump(records), state, error, db.now(), query),
    )
    changed()
    return None


def summary():
    with db.database() as con:
        con.execute("begin")
        cfg = api.public(con)
        candidates = db.rows(
            con,
            "select key,title,state,error,created,query from candidate order by created desc",
        )
        return dict(
            settings=cfg,
            batch=backfill.snapshot(con, cfg),
            queue=candidates,
            usage=db.rows(con, "select * from ai_usage order by id desc limit 12"),
        )


def process(key, auto=True, preview=None):
    import library

    with db.database() as con:
        con.execute("begin immediate")
        cfg = api.settings(con)
        row = con.execute("select * from candidate where key=?", (key,)).fetchone()
        if not row or row["state"] == "working":
            raise api.Problem("该任务已完成或正在处理")
        if auto and row["state"] != "queued":
            return None
        con.execute("update candidate set state='working',error='' where key=?", (key,))
    changed()
    try:
        records = json.loads(row["records"])
        item = max(
            (r["item"] for r in records.values()), key=lambda i: len(i["abstract"])
        )
        args = ()
        if preview:
            v = engine.PREVIEWS.get(preview)
            if (
                not v
                or time.monotonic() - v[0] > 900
                or v[1:3] != (key, cfg["revision"])
            ):
                raise api.Problem("预览已过期，请重新选择")
            args = v[3:5]
        obj = engine.analyze(item, cfg, "auto" if auto else "manual", *args)
        with db.database() as con:
            con.execute("begin immediate")
            latest = con.execute(
                "select records from candidate where key=?", (key,)
            ).fetchone()
            records = json.loads(latest[0])
            watch = db.rows(con, "select * from watch")
            for provider, r in records.items():
                tags = [
                    f
                    for f in db.rows(con, "select * from feed")
                    if f["id"] in r["feeds"]
                ]
                wid = library.store(con, r["item"], provider, tags, watch, r["notify"])
            eid = con.execute(
                "select id from edition where edition_key=?", (key,)
            ).fetchone()[0]
            engine.save(con, eid, obj)
            con.execute("delete from candidate where key=?", (key,))
            if (
                row["query"]
                and library.status.get("query") == row["query"]
                and wid not in library.status["result"]
            ):
                library.status["result"].append(wid)
        return wid
    except Exception as e:
        msg = (
            str(e) if isinstance(e, api.Problem) else "分析未完成，请检查模型响应后重试"
        )
        with db.database() as con:
            con.execute(
                "update candidate set state='failed',error=? where key=?", (msg, key)
            )
        raise api.Problem(msg) from None
    finally:
        changed()


def worker(stop):
    with db.database() as con:
        backfill.recover(con)
        con.execute("update candidate set state='queued' where state='working'")
        con.execute("update ai_usage set status='interrupted' where status='running'")
    day = db.now()[:10]
    while not stop.is_set():
        signal.clear()
        try:
            if db.now()[:10] != day:
                day = db.now()[:10]
                changed()
            with db.database() as con:
                cfg = api.public(con)
                task = con.execute(
                    """select key from candidate where state='queued'
                   order by (query<>'') desc,created limit 1"""
                ).fetchone()
            if cfg["enabled"] and cfg["used"] < cfg["daily"] and task:
                with worker_lock:
                    process(task[0])
                stop.wait(1)
                continue
            if cfg["used"] < cfg["daily"]:
                if backfill.step(changed):
                    stop.wait(1)
                    continue
                if cfg["enabled"] and backfill.auto_enqueue_if_needed():
                    changed()
                    if backfill.step(changed):
                        stop.wait(1)
                        continue
        except Exception:
            # Back off after a failed model call, leaving the item visible for retry.
            stop.wait(45)
            continue
        signal.wait(timeout=45)


def run(b):
    op = b["op"]
    if op == "batch":
        topic_ids = None
        if b.get("topic_id"):
            import library

            with db.database() as con:
                topic_ids = library.descendant_topic_ids(con, int(b["topic_id"]))
        run_id = backfill.control(b["action"], b.get("id"), topic_ids=topic_ids)
        changed()
        return run_id
    if op == "code":
        return engine.check_code(b["id"], b["url"])
    if op == "configure":
        result = api.configure(b)
        changed()
        return result
    if op == "test":
        with db.database() as con:
            cfg = api.settings(con)
        obj, _ = api.call(
            cfg,
            "Return only JSON.",
            'Connection test. Return {"ok":true}.',
            "test",
            secrets.token_hex(12),
        )
        if obj.get("ok") is not True:
            raise api.Problem("连接成功，但 JSON 测试未通过")
        return cfg["model"]
    if op == "preview":
        return engine.preview(b)
    if op == "manual":
        if b["mode"] == "link":
            result = engine.manual(b)
        else:
            with db.database() as con:
                wid = engine.paper(con, b["eid"])["work_id"]
            with backfill.exclusive(wid):
                result = engine.manual(b)
        changed()
        return result
    if op == "retry":
        with db.database() as con:
            con.execute(
                "update candidate set state='queued',error='' where state='failed'"
            )
        changed()
        return True
    if op == "admit":
        if not worker_lock.acquire(False):
            raise api.Problem("自动总结正在运行，请稍后再试")
        try:
            return process(b["key"], False, b.get("token"))
        finally:
            worker_lock.release()
    raise api.Problem("未知分析操作")
