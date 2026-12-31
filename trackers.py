"""Topic-scoped researcher/group/website trackers (GitHub, OpenAlex Scholar, RSS/Atom, ResearchGate, Google Scholar, Homepages)."""

import hashlib
import json
import re
import xml.etree.ElementTree as ET
from urllib.parse import urljoin, urlsplit

import requests

import db
import providers

TRACKER_KINDS = (
    "github",
    "scholar",
    "rss",
    "researchgate",
    "google_scholar",
    "homepage",
    "custom",
)

HEADERS = {"User-Agent": "ResearchPilot/0.7 (personal literature workspace)"}


def _clean_url(raw):
    s = (raw or "").strip()
    if not s:
        return ""
    if s.startswith(("http://", "https://")):
        return s
    return s


def _normalize_target(kind, target):
    s = (target or "").strip()
    if not s:
        raise ValueError("请填写目标地址、GitHub 账号/仓库或学者标识")
    if kind == "github":
        s = re.sub(r"^https?://(www\.)?github\.com/", "", s, flags=re.I).strip("/")
        s = s.removesuffix(".git")
        parts = [p for p in s.split("/") if p]
        if not parts or len(parts) > 2 or any(not re.fullmatch(r"[\w.-]+", p) for p in parts):
            raise ValueError("GitHub 目标请填写用户名/组织名（如 stanford-sep）或 owner/repo")
        return "/".join(parts)
    if kind in ("rss", "researchgate", "google_scholar", "homepage", "custom"):
        if not s.startswith(("http://", "https://")):
            s = "https://" + s
        u = urlsplit(s)
        if not u.hostname:
            raise ValueError("请填写有效的网址（例如 https://...）")
        return s
    return s


def list_trackers(con, feed_ids=None):
    if feed_ids is None:
        rows = db.rows(con, "SELECT * FROM topic_tracker ORDER BY id DESC")
    elif not feed_ids:
        rows = db.rows(
            con, "SELECT * FROM topic_tracker WHERE feed_id IS NULL ORDER BY id DESC"
        )
    else:
        placeholders = ",".join("?" for _ in feed_ids)
        rows = db.rows(
            con,
            f"SELECT * FROM topic_tracker WHERE feed_id IN ({placeholders}) ORDER BY id DESC",
            *feed_ids,
        )
    out = []
    for r in rows:
        r["meta"] = json.loads(r.pop("meta_json", "{}") or "{}")
        r["unread_count"] = con.execute(
            "SELECT count(*) FROM tracker_item WHERE tracker_id=? AND is_read=0",
            (r["id"],),
        ).fetchone()[0]
        r["item_count"] = con.execute(
            "SELECT count(*) FROM tracker_item WHERE tracker_id=?",
            (r["id"],),
        ).fetchone()[0]
        out.append(r)
    return out


def list_items(con, feed_ids=None, tracker_id=0, limit=60):
    args = []
    where = []
    if tracker_id:
        where.append("i.tracker_id=?")
        args.append(tracker_id)
    elif feed_ids is not None:
        if not feed_ids:
            return []
        placeholders = ",".join("?" for _ in feed_ids)
        where.append(f"t.feed_id IN ({placeholders})")
        args.extend(feed_ids)
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    args.append(min(max(1, int(limit)), 200))
    rows = db.rows(
        con,
        f"""SELECT i.*, t.name tracker_name, t.kind tracker_kind, t.feed_id
        FROM tracker_item i JOIN topic_tracker t ON t.id=i.tracker_id
        {clause}
        ORDER BY i.published_at DESC, i.id DESC LIMIT ?""",
        *args,
    )
    for r in rows:
        r["metrics"] = json.loads(r.pop("metrics_json", "{}") or "{}")
        r["payload"] = json.loads(r.pop("payload_json", "{}") or "{}")
    return rows


def create_tracker(con, payload):
    kind = str(payload.get("kind") or "homepage").strip()
    if kind not in TRACKER_KINDS:
        raise ValueError("未知关注类型")
    name = str(payload.get("name") or "").strip()
    target = _normalize_target(kind, payload.get("target"))
    if not name:
        name = target
    feed_id = payload.get("feed_id")
    feed_id = int(feed_id) if feed_id not in (None, "", 0, "0") else None
    scholar_query = str(payload.get("scholar_query") or "").strip()
    note = str(payload.get("note") or "").strip()
    tid = con.execute(
        """INSERT INTO topic_tracker(feed_id,name,kind,target,scholar_query,note,meta_json,created)
        VALUES(?,?,?,?,?,?,?,?)""",
        (feed_id, name, kind, target, scholar_query, note, "{}", db.now()),
    ).lastrowid
    return con.execute("SELECT * FROM topic_tracker WHERE id=?", (tid,)).fetchone()


def update_tracker(con, tid, payload):
    row = con.execute("SELECT * FROM topic_tracker WHERE id=?", (tid,)).fetchone()
    if not row:
        raise ValueError("未找到该关注项")
    kind = str(payload.get("kind", row["kind"])).strip()
    if kind not in TRACKER_KINDS:
        raise ValueError("未知关注类型")
    name = str(payload.get("name", row["name"])).strip() or row["name"]
    target = _normalize_target(kind, payload.get("target", row["target"]))
    feed_id = payload.get("feed_id", row["feed_id"])
    feed_id = int(feed_id) if feed_id not in (None, "", 0, "0") else None
    scholar_query = str(payload.get("scholar_query", row["scholar_query"])).strip()
    note = str(payload.get("note", row["note"])).strip()
    con.execute(
        """UPDATE topic_tracker
        SET feed_id=?, name=?, kind=?, target=?, scholar_query=?, note=?
        WHERE id=?""",
        (feed_id, name, kind, target, scholar_query, note, tid),
    )
    return True


def delete_tracker(con, tid):
    con.execute("DELETE FROM topic_tracker WHERE id=?", (int(tid),))
    return True


def mark_read(con, item_id=None, tracker_id=None, feed_ids=None):
    if item_id:
        con.execute("UPDATE tracker_item SET is_read=1 WHERE id=?", (int(item_id),))
    elif tracker_id:
        con.execute(
            "UPDATE tracker_item SET is_read=1 WHERE tracker_id=?", (int(tracker_id),)
        )
    elif feed_ids:
        placeholders = ",".join("?" for _ in feed_ids)
        con.execute(
            f"UPDATE tracker_item SET is_read=1 WHERE tracker_id IN (SELECT id FROM topic_tracker WHERE feed_id IN ({placeholders}))",
            feed_ids,
        )
    else:
        con.execute("UPDATE tracker_item SET is_read=1")
    return True


def _save_items(con, tracker_id, items):
    added = 0
    for it in items:
        cur = con.execute(
            """INSERT INTO tracker_item(
                tracker_id, external_id, kind, title, summary, url, published_at, metrics_json, payload_json, created_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(tracker_id, external_id) DO UPDATE SET
                title=excluded.title,
                summary=CASE WHEN length(excluded.summary)>0 THEN excluded.summary ELSE summary END,
                url=CASE WHEN length(excluded.url)>0 THEN excluded.url ELSE url END,
                published_at=CASE WHEN length(excluded.published_at)>0 THEN excluded.published_at ELSE published_at END,
                metrics_json=excluded.metrics_json,
                payload_json=CASE WHEN excluded.payload_json<>'{}' THEN excluded.payload_json ELSE payload_json END""",
            (
                tracker_id,
                str(it["external_id"]),
                it.get("kind", "update"),
                it["title"],
                (it.get("summary") or "")[:1200],
                it.get("url") or "",
                it.get("published_at") or "",
                db.dump(it.get("metrics") or {}),
                db.dump(it.get("payload") or {}),
                db.now(),
            ),
        )
        if cur.rowcount:
            added += 1
    return added


def _fetch_github(target):
    gh_headers = {**HEADERS, "Accept": "application/vnd.github+json"}
    items = []
    meta = {"profile_url": f"https://github.com/{target}"}
    if "/" in target:
        r = requests.get(
            f"https://api.github.com/repos/{target}", headers=gh_headers, timeout=(8, 20)
        )
        if not r.ok:
            raise ValueError(f"GitHub API 返回 HTTP {r.status_code}")
        repo = r.json()
        meta.update(
            stars=repo.get("stargazers_count", 0),
            language=repo.get("language") or "",
            description=repo.get("description") or "",
            profile_url=repo.get("html_url") or meta["profile_url"],
        )
        items.append(
            dict(
                external_id="repo:" + target,
                kind="repo",
                title=repo.get("full_name") or target,
                summary=repo.get("description") or "开源代码仓库",
                url=repo.get("html_url") or meta["profile_url"],
                published_at=(repo.get("pushed_at") or repo.get("updated_at") or "")[:19],
                metrics=dict(
                    stars=repo.get("stargazers_count", 0),
                    forks=repo.get("forks_count", 0),
                    language=repo.get("language") or "",
                ),
            )
        )
        rel = requests.get(
            f"https://api.github.com/repos/{target}/releases",
            params={"per_page": 8},
            headers=gh_headers,
            timeout=(8, 20),
        )
        if rel.ok:
            for x in rel.json()[:8]:
                items.append(
                    dict(
                        external_id="rel:" + str(x.get("id")),
                        kind="release",
                        title=f"{target} · {x.get('name') or x.get('tag_name')}",
                        summary=(x.get("body") or "")[:500],
                        url=x.get("html_url") or meta["profile_url"],
                        published_at=(x.get("published_at") or "")[:19],
                        metrics=dict(tag=x.get("tag_name") or ""),
                    )
                )
    else:
        u = requests.get(
            f"https://api.github.com/users/{target}", headers=gh_headers, timeout=(8, 20)
        )
        if not u.ok:
            raise ValueError(f"GitHub 未找到用户或组织 {target}（HTTP {u.status_code}）")
        profile = u.json()
        meta.update(
            display_name=profile.get("name") or target,
            bio=profile.get("bio") or "",
            public_repos=profile.get("public_repos", 0),
            followers=profile.get("followers", 0),
            profile_url=profile.get("html_url") or meta["profile_url"],
        )
        repos = requests.get(
            f"https://api.github.com/users/{target}/repos",
            params={"sort": "pushed", "per_page": 12},
            headers=gh_headers,
            timeout=(8, 20),
        )
        if repos.ok:
            for repo in repos.json()[:12]:
                if repo.get("fork") and (repo.get("stargazers_count") or 0) < 5:
                    continue
                items.append(
                    dict(
                        external_id="repo:" + str(repo.get("id")),
                        kind="repo",
                        title=repo.get("full_name") or repo.get("name") or "",
                        summary=repo.get("description") or "暂无仓库简介",
                        url=repo.get("html_url") or "",
                        published_at=(repo.get("pushed_at") or repo.get("updated_at") or "")[:19],
                        metrics=dict(
                            stars=repo.get("stargazers_count", 0),
                            forks=repo.get("forks_count", 0),
                            language=repo.get("language") or "",
                        ),
                    )
                )
    return meta, items


def _fetch_scholar(query):
    q = (query or "").strip()
    if not q:
        raise ValueError("请填写学者姓名、ORCID 或 OpenAlex Author ID")
    author = None
    orcid_match = re.search(r"\d{4}-\d{4}-\d{4}-\d{3}[\dX]", q, re.I)
    if re.fullmatch(r"https?://openalex\.org/A\d+|A\d+", q, re.I):
        aid = q.rsplit("/", 1)[-1].upper()
        author = providers.request(f"https://api.openalex.org/authors/{aid}", {}).json()
    elif orcid_match:
        orcid = orcid_match.group(0).upper()
        author = providers.request(
            f"https://api.openalex.org/authors/https://orcid.org/{orcid}", {}
        ).json()
    else:
        res = providers.request(
            "https://api.openalex.org/authors",
            {"search": q, "sort": "cited_by_count:desc", "per_page": 3},
        ).json()
        results = res.get("results") or []
        if results:
            author = results[0]
    if not author or not author.get("id"):
        raise ValueError(f"未在 OpenAlex 找到学者：{q}")

    aid = author["id"].rsplit("/", 1)[-1]
    inst = ""
    affs = author.get("affiliations") or []
    if affs and isinstance(affs[0], dict):
        inst = ((affs[0].get("institution") or {}).get("display_name")) or ""
    meta = dict(
        openalex_id=author["id"],
        display_name=author.get("display_name") or q,
        institution=inst,
        works_count=author.get("works_count", 0),
        cited_by_count=author.get("cited_by_count", 0),
        h_index=(author.get("summary_stats") or {}).get("h_index", 0),
        profile_url=author.get("orcid") or author["id"],
    )
    works_resp = providers.request(
        "https://api.openalex.org/works",
        {
            "filter": f"authorships.author.id:{aid}",
            "sort": "publication_date:desc",
            "per_page": 12,
            "select": providers.OPENALEX_SELECT,
        },
    ).json()
    items = []
    for raw in works_resp.get("results") or []:
        paper = providers.alex(raw)
        if not paper.get("title"):
            continue
        items.append(
            dict(
                external_id="paper:" + paper["key"],
                kind="paper",
                title=paper["title"],
                summary=(paper.get("abstract") or "")[:360] or (paper.get("venue") or ""),
                url=paper.get("url") or "",
                published_at=paper.get("date") or "",
                metrics=dict(
                    citations=paper.get("citations", 0),
                    venue=paper.get("venue") or "",
                ),
                payload=paper,
            )
        )
    return meta, items


def _fetch_rss(url):
    r = requests.get(url, headers=HEADERS, timeout=(8, 25))
    if not r.ok:
        raise ValueError(f"RSS 订阅返回 HTTP {r.status_code}")
    root = ET.fromstring(r.content)
    feed_title = (
        root.findtext("./channel/title")
        or root.findtext("{*}title")
        or urlsplit(url).hostname
        or url
    )
    items = []
    # RSS 2.0
    for node in root.findall("./channel/item")[:15]:
        title = providers.clean(node.findtext("title"))
        link = (node.findtext("link") or "").strip()
        desc = providers.clean(node.findtext("description"))
        pub = (node.findtext("pubDate") or node.findtext("{*}date") or "").strip()
        guid = (node.findtext("guid") or link or title).strip()
        if title:
            items.append(
                dict(
                    external_id="rss:" + hashlib.sha1(guid.encode()).hexdigest()[:16],
                    kind="post",
                    title=title,
                    summary=desc[:420],
                    url=link,
                    published_at=pub[:25],
                )
            )
    # Atom
    if not items:
        for node in root.findall("{*}entry")[:15]:
            title = providers.clean(node.findtext("{*}title"))
            link_el = node.find("{*}link")
            link = (link_el.attrib.get("href") if link_el is not None else "") or ""
            desc = providers.clean(
                node.findtext("{*}summary") or node.findtext("{*}content")
            )
            pub = (
                node.findtext("{*}updated") or node.findtext("{*}published") or ""
            ).strip()
            guid = (node.findtext("{*}id") or link or title).strip()
            if title:
                items.append(
                    dict(
                        external_id="atom:"
                        + hashlib.sha1(guid.encode()).hexdigest()[:16],
                        kind="post",
                        title=title,
                        summary=desc[:420],
                        url=link,
                        published_at=pub[:19],
                    )
                )
    return dict(feed_title=providers.clean(feed_title), profile_url=url), items


def _fetch_webpage_and_optional_scholar(kind, target, scholar_query, old_meta):
    meta = dict(old_meta or {}, profile_url=target)
    items = []
    note_msg = ""
    # ResearchGate and Google Scholar often enforce anti-bot gates; probe gently and never bypass.
    if kind in ("homepage", "custom"):
        try:
            r = requests.get(target, headers=HEADERS, timeout=(8, 18))
            if r.ok and "text/html" in (r.headers.get("content-type") or "").lower():
                html_txt = r.text[:120000]
                m_title = re.search(
                    r"<title[^>]*>(.*?)</title>", html_txt, flags=re.I | re.S
                )
                if m_title:
                    meta["page_title"] = providers.clean(m_title.group(1))[:140]
                # Auto-discover RSS/Atom link if available
                m_rss = re.search(
                    r'<link[^>]+type=["\']application/(?:rss|atom)\+xml["\'][^>]+href=["\']([^"\']+)["\']',
                    html_txt,
                    flags=re.I,
                )
                if m_rss:
                    rss_url = urljoin(target, m_rss.group(1))
                    meta["discovered_rss"] = rss_url
                    try:
                        _, rss_items = _fetch_rss(rss_url)
                        items.extend(rss_items)
                    except Exception:
                        pass
                text_only = providers.clean(re.sub(r"<script.*?</script>|<style.*?</style>", " ", html_txt, flags=re.I | re.S))
                fp = hashlib.sha256(text_only[:12000].encode("utf-8", "ignore")).hexdigest()[:16]
                if old_meta.get("fingerprint") and old_meta.get("fingerprint") != fp and not items:
                    items.append(
                        dict(
                            external_id="page:" + fp,
                            kind="update",
                            title=f"网页内容有更新 · {meta.get('page_title') or urlsplit(target).hostname}",
                            summary="检测到该课题组/专家主页正文发生变化，点击直接打开查看最新动态。",
                            url=target,
                            published_at=db.now()[:16],
                        )
                    )
                meta["fingerprint"] = fp
            else:
                note_msg = f"站点返回 HTTP {r.status_code}，已保留直达主页卡片"
        except Exception:
            note_msg = "站点暂不可直接探测，已保留直达主页卡片"
    else:
        meta["platform_note"] = (
            "ResearchGate / Google Scholar 需在浏览器访问主页；配置下方并联学者名后可自动通过 OpenAlex 同步新论文。"
        )

    if scholar_query:
        s_meta, s_items = _fetch_scholar(scholar_query)
        meta["linked_scholar"] = s_meta
        items.extend(s_items)

    return meta, items, note_msg


def refresh_tracker(tracker_id):
    with db.database() as con:
        row = con.execute(
            "SELECT * FROM topic_tracker WHERE id=?", (int(tracker_id),)
        ).fetchone()
        if not row:
            raise ValueError("未找到该关注项")
        row = dict(row)
        old_meta = json.loads(row.get("meta_json") or "{}")

    error = ""
    meta = old_meta
    items = []
    try:
        kind = row["kind"]
        if kind == "github":
            meta, items = _fetch_github(row["target"])
        elif kind == "scholar":
            meta, items = _fetch_scholar(row["target"])
        elif kind == "rss":
            meta, items = _fetch_rss(row["target"])
        else:
            meta, items, note_msg = _fetch_webpage_and_optional_scholar(
                kind, row["target"], row.get("scholar_query", ""), old_meta
            )
            if note_msg and not items:
                error = note_msg
    except Exception as e:
        error = str(e)[:220]

    with db.database() as con:
        con.execute(
            "UPDATE topic_tracker SET meta_json=?, last_checked=?, last_error=? WHERE id=?",
            (db.dump(meta), db.now(), error, row["id"]),
        )
        added = _save_items(con, row["id"], items) if items else 0
    return dict(id=row["id"], added=added, total=len(items), error=error, meta=meta)
