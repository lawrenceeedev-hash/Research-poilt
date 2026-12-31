"""Normalized public metadata & citation graph adapters. Private material never enters."""

import re
import html
import xml.etree.ElementTree as ET
import requests
import time
from urllib.parse import quote
from db import ROOT
import yaml

try:
    seismic_profile = yaml.safe_load((ROOT / "topics.example.yaml").read_text("utf8"))[
        "profiles"
    ]["seismic_diffusion"]
except Exception:
    seismic_profile = {"topics": []}


def clean(txt):
    return " ".join(html.unescape(re.sub("<[^>]*>", " ", txt or "")).split())


def norm(txt):
    return re.sub(r"[\W_]+", "", (txt or "").casefold())


def first(x):
    return (x or [""])[0]


def doi(x):
    return re.sub(r"^(https?://(dx\.)?doi.org/|doi:\s*)", "", (x or "").strip().lower())


def cross(a):
    typ = a.get("type")
    kind = {"journal-article": "journal", "proceedings-article": "conference"}.get(
        typ, "unknown"
    )
    if typ == "posted-content" and a.get("subtype") == "preprint":
        kind = "preprint"
    refs = [
        doi(r["id"])
        for k, v in (a.get("relation") or {}).items()
        if k in ("is-preprint-of", "has-preprint", "is-version-of")
        for r in v
        if r.get("id-type") == "doi"
    ]
    date = (
        a.get("published-online") or a.get("published") or a.get("issued") or {}
    ).get("date-parts", [[]])[0]
    authors = [
        clean((p.get("given", "") + " " + p.get("family", "")) or p.get("name", ""))
        for p in a.get("author", [])
    ]
    d = doi(a["DOI"])
    return dict(
        title=clean(first(a.get("title"))),
        kind=kind,
        key=d,
        ids=[d, *refs],
        date="-".join(str(n).zfill(2) for n in date if n),
        authors=authors,
        venue=first(a.get("container-title")),
        url="https://doi.org/" + d,
        abstract=clean(a.get("abstract")),
        pdf="",
        citations=int(a.get("is-referenced-by-count") or 0),
        references=[],
        concepts=[],
        extra=a.get("ISSN", []) + [p.get("ORCID", "") for p in a.get("author", [])],
    )


def alex(a):
    loc = a.get("primary_location") or {}
    source = loc.get("source") or {}
    authors = a.get("authorships") or []
    d = doi(a.get("doi"))
    key = d or a["id"]
    kind = "unknown"
    if a.get("type") == "preprint" or d.startswith("10.48550/arxiv."):
        kind = "preprint"
    elif source.get("type") in ("journal", "conference") and a.get("type") in (
        "article",
        "proceedings-article",
    ):
        kind = source["type"]
    if d.startswith("10.48550/arxiv."):
        key = "arxiv:" + d.split("arxiv.")[-1]
    idx = a.get("abstract_inverted_index") or {}
    abstract = " ".join(
        w for _, w in sorted((i, w) for w, positions in idx.items() for i in positions)
    )
    topics = a.get("topics") or a.get("concepts") or []
    concepts = [
        t["display_name"]
        for t in topics[:8]
        if isinstance(t, dict) and t.get("display_name")
    ]
    references = [
        r for r in (a.get("referenced_works") or [])[:40] if isinstance(r, str)
    ]
    return dict(
        title=clean(a.get("title")),
        kind=kind,
        key=key,
        ids=list(filter(None, [key, d, a["id"]])),
        date=a.get("publication_date") or "",
        authors=[p["author"].get("display_name") or "" for p in authors],
        venue=source.get("display_name") or "",
        url="https://doi.org/" + d if d else (loc.get("landing_page_url") or a["id"]),
        abstract=abstract,
        pdf=(a.get("best_oa_location") or {}).get("pdf_url") or "",
        citations=int(a.get("cited_by_count") or 0),
        references=references,
        concepts=concepts,
        extra=(source.get("issn") or [])
        + [
            (p["author"].get("orcid") or "") + " " + (p["author"].get("id") or "")
            for p in authors
        ],
    )


def arxiv(entry):
    def t(k):
        return clean(entry.findtext("{*}" + k))

    v = t("id").split("/abs/")[-1].lower()
    family = re.sub(r"v\d+$", "", v)
    return dict(
        title=t("title"),
        kind="preprint",
        key="arxiv:" + v,
        ids=list(
            filter(None, ["arxiv:" + family, "10.48550/arxiv." + family, doi(t("doi"))])
        ),
        date=t("updated")[:10],
        authors=[clean(p.findtext("{*}name")) for p in entry.findall("{*}author")],
        venue="arXiv",
        url="https://arxiv.org/abs/" + v,
        abstract=t("summary"),
        pdf="https://arxiv.org/pdf/" + v,
        citations=0,
        references=[],
        concepts=[],
        extra=[],
    )


def match(item, feed, domain=None):
    title = norm(item.get("title", ""))
    if not title:
        return False
    preset_key = (domain or {}).get("preset_key", "seismic_ai")
    i = feed.get("id", 0)
    if (
        preset_key == "seismic_ai"
        and 1 <= i <= 3
        and len(seismic_profile.get("topics", [])) >= i
        and "seismic" in (feed.get("query", "").lower())
    ):
        terms = seismic_profile["topics"][i - 1]["task_any"]
        check_title = title
        if i == 3:
            # "Denoising diffusion probabilistic model" describes a model family.
            check_title = re.sub(r"(?<!seismic)denoisingdiffusion", "diffusion", title)
        return (
            "seismic" in check_title
            or "地震" in check_title
            or "seismogram" in check_title
        ) and any(
            norm(w) in check_title
            for w in terms + (["interpolation", "reconstruction"] if i == 1 else [])
        )
    tokens = [norm(w) for w in (feed.get("query") or "").split() if len(norm(w)) >= 2]
    if not tokens:
        return True
    haystack = norm(item.get("title", "") + " " + item.get("abstract", ""))
    if all(w in haystack for w in tokens):
        return True
    if len(tokens) >= 3:
        hits = sum(1 for w in tokens if w in title)
        if hits >= max(2, len(tokens) - 1):
            return True
    return False


def reasons(item, watch):
    hits = []
    for w in watch:
        term = norm(w["term"])
        if not term:
            continue
        if w["kind"] == "author":
            candidates = item["authors"]
            if any(
                term in (norm(x), norm(" ".join(x.split()[::-1]))) for x in candidates
            ) or any(term in norm(x) for x in item.get("extra", []) if "http" in x):
                hits.append(w["term"])
        elif term == norm(item.get("venue", "")) or term in [
            norm(x) for x in item.get("extra", [])
        ]:
            hits.append(w["term"])
    return hits


def request(url, params):
    r = requests.get(
        url,
        params=params,
        headers={"User-Agent": "ResearchPilot/0.6 (personal research workspace)"},
        timeout=(8, 32),
    )
    if r.status_code == 429:
        raise ValueError("请求配额用尽，稍后重试")
    if not r.ok:
        raise ValueError("HTTP " + str(r.status_code))
    return r


last_arxiv = 0

OPENALEX_SELECT = (
    "id,title,type,publication_date,authorships,primary_location,"
    "abstract_inverted_index,best_oa_location,doi,cited_by_count,referenced_works,topics"
)


def fetch(provider, q, start, stop, cursor="", manual=False):
    global last_arxiv
    if provider == "Crossref":
        params = {
            "query.title": q,
            "rows": 60,
            "filter": f"from-pub-date:{start},until-pub-date:{stop},type:journal-article,type:proceedings-article,type:posted-content",
        }
        if not manual:
            params["filter"] = params["filter"].replace("pub-date", "index-date")
            params["cursor"] = cursor or "*"
        if doi(q).startswith("10."):
            a = request(
                "https://api.crossref.org/works/" + quote(doi(q), safe="/"), {}
            ).json()["message"]
            return [cross(a)], ""
        msg = request("https://api.crossref.org/works", params).json()["message"]
        data = msg["items"]
        return [cross(a) for a in data], (
            msg.get("next-cursor", "") if len(data) == 60 else ""
        )
    if provider == "OpenAlex":
        params = {
            "filter": "title.search:"
            + " AND ".join(q.split())
            + f",from_publication_date:{start},to_publication_date:{stop}",
            "per_page": 60,
            "select": OPENALEX_SELECT,
        }
        if not manual:
            params["cursor"] = cursor or "*"
        msg = request("https://api.openalex.org/works", params).json()
        return [alex(a) for a in msg["results"]], (
            (msg["meta"].get("next_cursor") or "") if len(msg["results"]) == 60 else ""
        )
    time.sleep(max(0, last_arxiv + 3.2 - time.monotonic()))
    last_arxiv = time.monotonic()
    query = " AND ".join("ti:" + t for t in q.split())
    if not manual:
        query += (
            " AND submittedDate:["
            + start.replace("-", "")
            + "0000 TO "
            + stop.replace("-", "")
            + "2359]"
        )
    params = {
        "search_query": query,
        "start": int(cursor or 0),
        "max_results": 60,
        "sortBy": "lastUpdatedDate",
        "sortOrder": "descending",
    }
    if q.lower().startswith("arxiv:"):
        params = {"id_list": q.split(":")[-1].strip()}
    root = ET.fromstring(request("https://export.arxiv.org/api/query", params).content)
    data = [arxiv(a) for a in root.findall("{*}entry")]
    if data and data[0]["title"] == "Error":
        raise ValueError("arXiv 查询暂不可用")
    return data, str(int(cursor or 0) + 60) if len(data) == 60 else ""


def fetch_classics(q, limit=40):
    """Fetch highly cited foundational works for a topic via OpenAlex."""
    params = {
        "search": q,
        "sort": "cited_by_count:desc",
        "per_page": min(max(5, int(limit)), 50),
        "select": OPENALEX_SELECT,
    }
    msg = request("https://api.openalex.org/works", params).json()
    return [alex(a) for a in msg.get("results", []) if a.get("title")]


def _resolve_openalex_work(edition_key, ids=None):
    candidates = []
    for k in [edition_key, *(ids or [])]:
        if not k:
            continue
        if k.startswith("https://openalex.org/W"):
            candidates.insert(0, "https://api.openalex.org/works/" + k.rsplit("/", 1)[-1])
        elif k.startswith("10."):
            candidates.append(
                "https://api.openalex.org/works/https://doi.org/" + quote(k, safe="/")
            )
        elif k.startswith("arxiv:"):
            fam = re.sub(r"v\d+$", "", k[6:])
            candidates.append(
                "https://api.openalex.org/works/https://doi.org/10.48550/arxiv."
                + quote(fam, safe="/")
            )
    for url in candidates:
        try:
            return request(url, {"select": OPENALEX_SELECT}).json()
        except Exception:
            continue
    return None


def fetch_citation_graph(edition_key, ids=None, limit=15):
    """Return latest citation count, top references, and top citing works from OpenAlex."""
    work = _resolve_openalex_work(edition_key, ids)
    if not work:
        raise ValueError("未在 OpenAlex 定位到该论文的引文记录")
    wid = work["id"].rsplit("/", 1)[-1]
    citations = int(work.get("cited_by_count") or 0)
    ref_ids = [
        r.rsplit("/", 1)[-1]
        for r in (work.get("referenced_works") or [])[:30]
        if isinstance(r, str) and "/W" in r
    ]
    references = []
    if ref_ids:
        try:
            res = request(
                "https://api.openalex.org/works",
                {
                    "filter": "openalex:" + "|".join(ref_ids[:25]),
                    "sort": "cited_by_count:desc",
                    "per_page": min(limit, 25),
                    "select": OPENALEX_SELECT,
                },
            ).json()
            references = [alex(a) for a in res.get("results", []) if a.get("title")]
        except Exception:
            references = []
    cited_by = []
    try:
        res = request(
            "https://api.openalex.org/works",
            {
                "filter": "cites:" + wid,
                "sort": "cited_by_count:desc",
                "per_page": min(limit, 25),
                "select": OPENALEX_SELECT,
            },
        ).json()
        cited_by = [alex(a) for a in res.get("results", []) if a.get("title")]
    except Exception:
        cited_by = []
    return dict(
        openalex_id=work["id"],
        citations=citations,
        references=references,
        cited_by=cited_by,
        raw_references=work.get("referenced_works") or [],
    )
