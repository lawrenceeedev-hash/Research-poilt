import json
import os
import sqlite3
import datetime as dt
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HOME = Path(
    os.environ.get(
        "RESEARCHPILOT_HOME",
        Path(os.environ.get("LOCALAPPDATA", Path.home())) / "ResearchPilot",
    )
)
DB = HOME / "research.sqlite3"


def now():
    return dt.datetime.now().isoformat(timespec="seconds")


def dump(x):
    return json.dumps(x, ensure_ascii=False)


@contextmanager
def database():
    db = sqlite3.connect(DB, timeout=20)
    db.row_factory = sqlite3.Row
    db.execute("pragma foreign_keys=on")
    try:
        with db:
            yield db
    finally:
        db.close()


def rows(db, query, *args):
    return [dict(r) for r in db.execute(query, args)]


def init():
    HOME.mkdir(parents=True, exist_ok=True)
    with database() as db:
        db.execute("pragma journal_mode=wal")
        if not db.execute("pragma user_version").fetchone()[0]:
            db.executescript(
                "BEGIN;\n"
                + (ROOT / "schema.sql").read_text("utf8")
                + """
            ALTER TABLE project ADD COLUMN goal TEXT DEFAULT '';
            CREATE TABLE source(id INTEGER PRIMARY KEY,project_id INTEGER REFERENCES project(id), path TEXT, mode TEXT, branch TEXT, updated TEXT, UNIQUE(project_id,path,branch));
            CREATE VIRTUAL TABLE search USING fts5(body,tokenize='trigram');
            CREATE TABLE feed(id INTEGER PRIMARY KEY,name TEXT UNIQUE, query TEXT, enabled INTEGER DEFAULT 1);
            CREATE TABLE watch(id INTEGER PRIMARY KEY,kind TEXT,term TEXT, UNIQUE(kind,term));
            CREATE TABLE details(id INTEGER PRIMARY KEY REFERENCES edition(id), authors TEXT, abstract TEXT, provider TEXT, ids TEXT, pdf TEXT);
            CREATE TABLE tags(work_id INTEGER REFERENCES work(id), feed_id INTEGER REFERENCES feed(id), PRIMARY KEY(work_id,feed_id));
            CREATE TABLE personal(work_id INTEGER PRIMARY KEY REFERENCES work(id), state TEXT, fav INTEGER DEFAULT 0);
            CREATE TABLE sync(key TEXT PRIMARY KEY, checked TEXT, error TEXT, total INTEGER, next_at TEXT, start TEXT, stop TEXT, cursor TEXT);
            CREATE TABLE pref(id INTEGER PRIMARY KEY,period INTEGER,priority INTEGER, weekday INTEGER,hour INTEGER, size INTEGER);
            INSERT INTO pref VALUES(1,12,2,0,9,5);
            INSERT INTO feed(name,query) VALUES ('地震数据超分辨率','seismic super resolution'),('地震信号拓频','seismic bandwidth extension'),('地震数据去噪','seismic denoising');
            PRAGMA user_version=1;
            COMMIT;"""
            )
        if db.execute("pragma user_version").fetchone()[0] < 2:
            db.executescript(
                """BEGIN;
            ALTER TABLE project ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE source ADD COLUMN depth INTEGER NOT NULL DEFAULT 30;
            PRAGMA user_version=2;
            COMMIT;"""
            )
        if db.execute("pragma user_version").fetchone()[0] < 3:
            db.executescript(
                """BEGIN;
            CREATE TABLE ai_settings(
              id INTEGER PRIMARY KEY CHECK(id=1),endpoint TEXT,model TEXT,
              auth TEXT,protected TEXT,enabled INTEGER,daily INTEGER,threshold INTEGER,revision INTEGER);
            INSERT INTO ai_settings VALUES(1,'https://opencode.ai/zen/go/v1/chat/completions',
              'deepseek-v4.1-flash','go','',1,100,80,1);
            CREATE TABLE candidate(
              key TEXT PRIMARY KEY, title TEXT NOT NULL, records TEXT NOT NULL,
              state TEXT NOT NULL, error TEXT NOT NULL, created TEXT, query TEXT);
            CREATE TABLE assessment(
              id INTEGER PRIMARY KEY,edition_id INTEGER NOT NULL REFERENCES edition(id),
              project_id INTEGER REFERENCES project(id),kind TEXT NOT NULL,level TEXT NOT NULL,
              model TEXT,endpoint TEXT,created TEXT,signature TEXT UNIQUE,
              data TEXT NOT NULL,usage TEXT,context_ref TEXT,source_hash TEXT);
            CREATE INDEX analysis_lookup ON assessment(edition_id,project_id,id);
            CREATE TABLE ai_usage(id INTEGER PRIMARY KEY,created TEXT, purpose TEXT, model TEXT, status TEXT, tokens INTEGER);
            PRAGMA user_version=3;
            COMMIT;"""
            )
        if db.execute("pragma user_version").fetchone()[0] < 4:
            db.executescript(
                """BEGIN;
            CREATE TABLE batch_run(
              id INTEGER PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('running','paused','finished')),
              created TEXT NOT NULL, finished TEXT, reason TEXT NOT NULL DEFAULT '',
              failures INTEGER NOT NULL DEFAULT 0);
            CREATE UNIQUE INDEX one_live_batch ON batch_run((1)) WHERE state!='finished';
            CREATE TABLE batch_task(
              id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL REFERENCES batch_run(id),
              work_id INTEGER NOT NULL REFERENCES work(id), edition_id INTEGER NOT NULL REFERENCES edition(id),
              state TEXT NOT NULL CHECK(state IN ('queued','working','done','failed','missing','skipped')),
              message TEXT NOT NULL DEFAULT '', report_id INTEGER REFERENCES assessment(id),
              updated TEXT NOT NULL, UNIQUE(batch_id,work_id));
            CREATE INDEX batch_next ON batch_task(batch_id,state,id);
            PRAGMA user_version=4;
            COMMIT;"""
            )
        if db.execute("pragma user_version").fetchone()[0] < 5:
            import domain_profiles as dp

            preset = dp.PRESETS["seismic_ai"]
            cols = {
                r["name"]
                for r in db.execute("PRAGMA table_info(details)").fetchall()
            }
            alters = []
            if "citations" not in cols:
                alters.append(
                    "ALTER TABLE details ADD COLUMN citations INTEGER NOT NULL DEFAULT 0;"
                )
            if "references_json" not in cols:
                alters.append(
                    "ALTER TABLE details ADD COLUMN references_json TEXT NOT NULL DEFAULT '[]';"
                )
            if "concepts_json" not in cols:
                alters.append(
                    "ALTER TABLE details ADD COLUMN concepts_json TEXT NOT NULL DEFAULT '[]';"
                )
            if "cited_updated" not in cols:
                alters.append(
                    "ALTER TABLE details ADD COLUMN cited_updated TEXT NOT NULL DEFAULT '';"
                )
            db.executescript(
                "BEGIN;\n"
                + "\n".join(alters)
                + """
            CREATE TABLE IF NOT EXISTS domain_profile(
              id INTEGER PRIMARY KEY CHECK(id=1),
              preset_key TEXT NOT NULL DEFAULT 'seismic_ai',
              name TEXT NOT NULL,
              description TEXT NOT NULL DEFAULT '',
              focus_keywords TEXT NOT NULL DEFAULT '[]',
              method_keywords TEXT NOT NULL DEFAULT '[]',
              core_venues TEXT NOT NULL DEFAULT '[]',
              prompt_context TEXT NOT NULL DEFAULT '',
              ingest_mode TEXT NOT NULL DEFAULT 'direct' CHECK(ingest_mode IN ('direct','screen_first')),
              updated TEXT NOT NULL DEFAULT ''
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS paper_search USING fts5(
              work_id UNINDEXED, title, abstract, authors, venue, summary, tokenize='trigram'
            );
            CREATE TABLE IF NOT EXISTS synthesis(
              id INTEGER PRIMARY KEY,
              project_id INTEGER REFERENCES project(id),
              kind TEXT NOT NULL DEFAULT 'direction',
              title TEXT NOT NULL DEFAULT '',
              question TEXT NOT NULL DEFAULT '',
              paper_ids TEXT NOT NULL DEFAULT '[]',
              model TEXT NOT NULL DEFAULT '',
              endpoint TEXT NOT NULL DEFAULT '',
              created TEXT NOT NULL,
              data TEXT NOT NULL,
              usage TEXT NOT NULL DEFAULT '{}',
              context_ref TEXT NOT NULL DEFAULT '[]'
            );
            CREATE INDEX IF NOT EXISTS synthesis_project ON synthesis(project_id, id DESC);
            PRAGMA user_version=5;
            COMMIT;"""
            )
            db.execute(
                """INSERT OR IGNORE INTO domain_profile(
                    id, preset_key, name, description, focus_keywords, method_keywords,
                    core_venues, prompt_context, ingest_mode, updated
                ) VALUES(1,?,?,?,?,?,?,?,?,?)""",
                (
                    preset["preset_key"],
                    preset["name"],
                    preset["description"],
                    dump(preset["focus_keywords"]),
                    dump(preset["method_keywords"]),
                    dump(preset["core_venues"]),
                    preset["prompt_context"],
                    preset["ingest_mode"],
                    now(),
                ),
            )
            reindex_all_papers(db)
        if db.execute("pragma user_version").fetchone()[0] < 6:
            feed_cols = {
                r["name"]
                for r in db.execute("PRAGMA table_info(feed)").fetchall()
            }
            alters = []
            if "parent_id" not in feed_cols:
                alters.append(
                    "ALTER TABLE feed ADD COLUMN parent_id INTEGER REFERENCES feed(id);"
                )
            if "description" not in feed_cols:
                alters.append(
                    "ALTER TABLE feed ADD COLUMN description TEXT NOT NULL DEFAULT '';"
                )
            if "keywords_json" not in feed_cols:
                alters.append(
                    "ALTER TABLE feed ADD COLUMN keywords_json TEXT NOT NULL DEFAULT '[]';"
                )
            if "venues_json" not in feed_cols:
                alters.append(
                    "ALTER TABLE feed ADD COLUMN venues_json TEXT NOT NULL DEFAULT '[]';"
                )
            if "color" not in feed_cols:
                alters.append(
                    "ALTER TABLE feed ADD COLUMN color TEXT NOT NULL DEFAULT '';"
                )
            if "sort_order" not in feed_cols:
                alters.append(
                    "ALTER TABLE feed ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;"
                )
            db.executescript(
                "BEGIN;\n"
                + "\n".join(alters)
                + """
            CREATE TABLE IF NOT EXISTS paper_note(
              work_id INTEGER PRIMARY KEY REFERENCES work(id),
              content TEXT NOT NULL DEFAULT '',
              updated TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS topic_tracker(
              id INTEGER PRIMARY KEY,
              feed_id INTEGER REFERENCES feed(id) ON DELETE CASCADE,
              name TEXT NOT NULL,
              kind TEXT NOT NULL CHECK(kind IN ('github','scholar','rss','researchgate','google_scholar','homepage','custom')),
              target TEXT NOT NULL,
              scholar_query TEXT NOT NULL DEFAULT '',
              note TEXT NOT NULL DEFAULT '',
              meta_json TEXT NOT NULL DEFAULT '{}',
              last_checked TEXT NOT NULL DEFAULT '',
              last_error TEXT NOT NULL DEFAULT '',
              created TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS tracker_by_feed ON topic_tracker(feed_id, id DESC);
            CREATE TABLE IF NOT EXISTS tracker_item(
              id INTEGER PRIMARY KEY,
              tracker_id INTEGER NOT NULL REFERENCES topic_tracker(id) ON DELETE CASCADE,
              external_id TEXT NOT NULL,
              kind TEXT NOT NULL DEFAULT 'update',
              title TEXT NOT NULL,
              summary TEXT NOT NULL DEFAULT '',
              url TEXT NOT NULL DEFAULT '',
              published_at TEXT NOT NULL DEFAULT '',
              metrics_json TEXT NOT NULL DEFAULT '{}',
              payload_json TEXT NOT NULL DEFAULT '{}',
              is_read INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL DEFAULT '',
              UNIQUE(tracker_id, external_id)
            );
            CREATE INDEX IF NOT EXISTS tracker_item_recent ON tracker_item(tracker_id, published_at DESC, id DESC);
            PRAGMA user_version=6;
            COMMIT;"""
            )
        if db.execute("pragma user_version").fetchone()[0] < 7:
            db.executescript(
                """BEGIN;
            CREATE TABLE IF NOT EXISTS paper_pdf(
              edition_id INTEGER PRIMARY KEY REFERENCES edition(id) ON DELETE CASCADE,
              rel_path TEXT NOT NULL,
              page_count INTEGER NOT NULL DEFAULT 0,
              figures_json TEXT NOT NULL DEFAULT '[]',
              pages_rel_path TEXT NOT NULL DEFAULT '',
              updated TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS paper_chat(
              id INTEGER PRIMARY KEY,
              work_id INTEGER NOT NULL REFERENCES work(id) ON DELETE CASCADE,
              edition_id INTEGER NOT NULL REFERENCES edition(id) ON DELETE CASCADE,
              role TEXT NOT NULL CHECK(role IN ('user','assistant')),
              backend TEXT NOT NULL DEFAULT '',
              model TEXT NOT NULL DEFAULT '',
              content TEXT NOT NULL,
              page INTEGER NOT NULL DEFAULT 0,
              quote TEXT NOT NULL DEFAULT '',
              images_json TEXT NOT NULL DEFAULT '[]',
              created TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS paper_chat_lookup ON paper_chat(work_id, id ASC);
            CREATE TABLE IF NOT EXISTS agent_config(
              id INTEGER PRIMARY KEY CHECK(id=1),
              default_backend TEXT NOT NULL DEFAULT 'http' CHECK(default_backend IN ('http','codex','agy')),
              codex_cmd TEXT NOT NULL DEFAULT 'codex.cmd',
              codex_model TEXT NOT NULL DEFAULT '',
              agy_cmd TEXT NOT NULL DEFAULT 'agy',
              agy_model TEXT NOT NULL DEFAULT '',
              updated TEXT NOT NULL DEFAULT ''
            );
            INSERT OR IGNORE INTO agent_config(id, default_backend, codex_cmd, codex_model, agy_cmd, agy_model, updated)
            VALUES(1, 'http', 'codex.cmd', '', 'agy', '', '');
            PRAGMA user_version=7;
            COMMIT;"""
            )
        if db.execute("pragma user_version").fetchone()[0] < 8:
            db.executescript(
                """BEGIN;
            CREATE TABLE IF NOT EXISTS automation_config(
              id INTEGER PRIMARY KEY CHECK(id=1),
              daily_enabled INTEGER NOT NULL DEFAULT 1,
              daily_hour INTEGER NOT NULL DEFAULT 8,
              sync_trackers INTEGER NOT NULL DEFAULT 1,
              auto_download_oa INTEGER NOT NULL DEFAULT 1,
              auto_summarize INTEGER NOT NULL DEFAULT 1,
              proxy_prefix TEXT NOT NULL DEFAULT '',
              last_daily_run TEXT NOT NULL DEFAULT '',
              updated TEXT NOT NULL DEFAULT ''
            );
            INSERT OR IGNORE INTO automation_config(
              id, daily_enabled, daily_hour, sync_trackers, auto_download_oa, auto_summarize, proxy_prefix, last_daily_run, updated
            ) VALUES(1, 1, 8, 1, 1, 1, '', '', '');
            UPDATE ai_settings SET daily=200 WHERE id=1 AND daily=12;
            PRAGMA user_version=8;
            COMMIT;"""
            )
        if db.execute("pragma user_version").fetchone()[0] < 9:
            db.executescript(
                """BEGIN;
            UPDATE automation_config SET proxy_prefix='' WHERE id=1;
            PRAGMA user_version=9;
            COMMIT;"""
            )
        if db.execute("pragma user_version").fetchone()[0] < 10:
            ac_cols = {
                r["name"]
                for r in db.execute("PRAGMA table_info(agent_config)").fetchall()
            }
            alters = []
            if "model_presets_json" not in ac_cols:
                alters.append(
                    "ALTER TABLE agent_config ADD COLUMN model_presets_json TEXT NOT NULL DEFAULT '[]';"
                )
            db.executescript(
                "BEGIN;\n"
                + "\n".join(alters)
                + """
            CREATE TABLE IF NOT EXISTS reader_translation(
              cache_key TEXT PRIMARY KEY,
              source_text TEXT NOT NULL,
              target_lang TEXT NOT NULL DEFAULT 'zh',
              mode TEXT NOT NULL DEFAULT 'translate',
              translation TEXT NOT NULL,
              model TEXT NOT NULL DEFAULT '',
              backend TEXT NOT NULL DEFAULT '',
              created TEXT NOT NULL
            );
            PRAGMA user_version=10;
            COMMIT;"""
            )


def index_paper(db, work_id):
    db.execute("DELETE FROM paper_search WHERE work_id=?", (work_id,))
    w = db.execute(
        "SELECT id, title FROM work WHERE id=? AND merged_into IS NULL", (work_id,)
    ).fetchone()
    if not w:
        return
    editions = rows(
        db,
        """SELECT e.id, e.venue, d.authors, d.abstract
        FROM edition e JOIN details d ON d.id=e.id
        WHERE e.work_id=?""",
        work_id,
    )
    abstracts = " ".join(e["abstract"] for e in editions if e["abstract"])
    venues = " ".join(e["venue"] for e in editions if e["venue"])
    authors = " ".join(
        " ".join(json.loads(e["authors"])) for e in editions if e["authors"]
    )
    rev = db.execute(
        """SELECT json_extract(a.data, '$.summary') s FROM assessment a
        JOIN edition e ON e.id=a.edition_id
        WHERE e.work_id=? AND a.kind='review'
        ORDER BY (a.level='PDF 文本') DESC, a.id DESC LIMIT 1""",
        (work_id,),
    ).fetchone()
    summary = (rev["s"] or "") if rev else ""
    db.execute(
        "INSERT INTO paper_search(work_id, title, abstract, authors, venue, summary) VALUES(?,?,?,?,?,?)",
        (work_id, w["title"], abstracts[:20000], authors[:4000], venues[:1000], summary),
    )


def reindex_all_papers(db):
    db.execute("DELETE FROM paper_search")
    for r in db.execute("SELECT id FROM work WHERE merged_into IS NULL").fetchall():
        index_paper(db, r["id"])
