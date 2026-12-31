"""Configurable research domain profiles and built-in presets."""

import json
import db

PRESETS = {
    "seismic_ai": {
        "preset_key": "seismic_ai",
        "name": "智能地震勘探处理",
        "description": "聚焦勘探地震数据超分辨率、信号拓频、去噪与反演中的人工智能与扩散生成方法",
        "focus_keywords": [
            "seismic",
            "seismogram",
            "seismic trace",
            "shot gather",
            "reflection seismic",
            "seismic section",
            "地震数据",
            "地震勘探",
            "地震道",
            "地震剖面",
        ],
        "method_keywords": [
            "diffusion",
            "DDPM",
            "DDIM",
            "score-based",
            "foundation model",
            "transformer",
            "physics-informed",
            "扩散模型",
        ],
        "core_venues": [
            "Geophysics",
            "IEEE Transactions on Geoscience and Remote Sensing",
            "Geophysical Journal International",
            "Geophysical Prospecting",
            "Computers & Geosciences",
            "Surveys in Geophysics",
        ],
        "prompt_context": (
            "你是勘探地震信号处理研究者，审阅人工智能、深度学习与扩散模型在地震数据处理、成像与反演中的文献。"
            "重点评估地震振幅与相位保真、弱反射保留、带外伪影、合成数据与实测工区泛化、强基线与消融严谨性。"
        ),
        "ingest_mode": "direct",
        "default_feeds": [
            ("地震数据超分辨率", "seismic super resolution"),
            ("地震信号拓频", "seismic bandwidth extension"),
            ("地震数据去噪", "seismic denoising"),
        ],
    },
    "general_cs_ai": {
        "preset_key": "general_cs_ai",
        "name": "通用计算机与 AI 科研",
        "description": "追踪大模型、推理规划、多模态、AI Agent 与机器学习系统中的高价值前沿论文与经典基线",
        "focus_keywords": [
            "language model",
            "agent",
            "reasoning",
            "multimodal",
            "retrieval",
            "machine learning",
            "deep learning",
        ],
        "method_keywords": [
            "transformer",
            "diffusion",
            "reinforcement learning",
            "scaling",
            "alignment",
            "agentic",
            "benchmark",
        ],
        "core_venues": [
            "NeurIPS",
            "ICML",
            "ICLR",
            "ACL",
            "EMNLP",
            "CVPR",
            "ICCV",
            "Nature",
            "Science",
            "IEEE Transactions on Pattern Analysis and Machine Intelligence",
        ],
        "prompt_context": (
            "你是严谨的计算机科学与人工智能领域审稿人，重点关注问题定义是否切中痛点、相对最接近前作的实质方法增量、"
            "强基线与消融实验严谨性、跨基准泛化能力、计算代价与可复现条件。"
        ),
        "ingest_mode": "direct",
        "default_feeds": [
            ("大模型推理与规划", "large language model reasoning"),
            ("AI Agent 与工具协作", "autonomous agent tool use"),
            ("高效模型架构与训练", "efficient transformer training"),
        ],
    },
    "custom": {
        "preset_key": "custom",
        "name": "通用自定义科研领域",
        "description": "适用于任意学科，自由配置订阅关键词、核心期刊/会议与 AI 评审关注点",
        "focus_keywords": [],
        "method_keywords": [],
        "core_venues": [],
        "prompt_context": (
            "你是严谨的学术领域审稿人与科研顾问，重点评估研究问题的重要性、相对最接近前作的真实方法增量、"
            "实验设计与强基线严谨性、适用边界与可复现条件。"
        ),
        "ingest_mode": "direct",
        "default_feeds": [],
    },
}


def _parse_list(raw):
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    if isinstance(raw, str):
        raw = raw.strip()
        if raw.startswith("["):
            try:
                data = json.loads(raw)
                if isinstance(data, list):
                    return [str(x).strip() for x in data if str(x).strip()]
            except Exception:
                pass
        return [x.strip() for x in raw.replace("，", ",").replace("\n", ",").split(",") if x.strip()]
    return []


def get_profile(con):
    row = con.execute("SELECT * FROM domain_profile WHERE id=1").fetchone()
    if not row:
        default = PRESETS["seismic_ai"]
        return dict(
            id=1,
            preset_key=default["preset_key"],
            name=default["name"],
            description=default["description"],
            focus_keywords=list(default["focus_keywords"]),
            method_keywords=list(default["method_keywords"]),
            core_venues=list(default["core_venues"]),
            prompt_context=default["prompt_context"],
            ingest_mode=default["ingest_mode"],
            updated="",
        )
    obj = dict(row)
    for k in ("focus_keywords", "method_keywords", "core_venues"):
        obj[k] = _parse_list(obj.get(k))
    return obj


def list_presets():
    return [
        dict(
            preset_key=p["preset_key"],
            name=p["name"],
            description=p["description"],
            focus_keywords=p["focus_keywords"],
            method_keywords=p["method_keywords"],
            core_venues=p["core_venues"],
            prompt_context=p["prompt_context"],
            ingest_mode=p["ingest_mode"],
            default_feeds=[dict(name=n, query=q) for n, q in p["default_feeds"]],
        )
        for p in PRESETS.values()
    ]


def save_profile(con, payload):
    preset_key = str(payload.get("preset_key") or "custom").strip()
    if payload.get("apply_preset") and preset_key in PRESETS:
        base = PRESETS[preset_key]
        name = base["name"]
        description = base["description"]
        focus_keywords = base["focus_keywords"]
        method_keywords = base["method_keywords"]
        core_venues = base["core_venues"]
        prompt_context = base["prompt_context"]
        ingest_mode = payload.get("ingest_mode") or base["ingest_mode"]
        if payload.get("replace_feeds"):
            con.execute("UPDATE feed SET enabled=0")
            for fname, fquery in base["default_feeds"]:
                existing = con.execute(
                    "SELECT id FROM feed WHERE name=?", (fname,)
                ).fetchone()
                if existing:
                    con.execute(
                        "UPDATE feed SET query=?, enabled=1 WHERE id=?",
                        (fquery, existing["id"]),
                    )
                else:
                    con.execute(
                        "INSERT INTO feed(name,query,enabled) VALUES(?,?,1)",
                        (fname, fquery),
                    )
            con.execute("UPDATE sync SET next_at=''")
    else:
        current = get_profile(con)
        name = str(payload.get("name", current["name"])).strip()
        if not name:
            raise ValueError("请填写研究领域名称")
        description = str(payload.get("description", current["description"])).strip()
        focus_keywords = (
            _parse_list(payload["focus_keywords"])
            if "focus_keywords" in payload
            else current["focus_keywords"]
        )
        method_keywords = (
            _parse_list(payload["method_keywords"])
            if "method_keywords" in payload
            else current["method_keywords"]
        )
        core_venues = (
            _parse_list(payload["core_venues"])
            if "core_venues" in payload
            else current["core_venues"]
        )
        prompt_context = str(
            payload.get("prompt_context", current["prompt_context"])
        ).strip() or PRESETS["custom"]["prompt_context"]
        ingest_mode = str(payload.get("ingest_mode", current["ingest_mode"])).strip()

    if ingest_mode not in ("direct", "screen_first"):
        raise ValueError("未知入库模式")

    con.execute(
        """INSERT INTO domain_profile(
            id, preset_key, name, description, focus_keywords, method_keywords,
            core_venues, prompt_context, ingest_mode, updated
        ) VALUES(1,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET
            preset_key=excluded.preset_key,
            name=excluded.name,
            description=excluded.description,
            focus_keywords=excluded.focus_keywords,
            method_keywords=excluded.method_keywords,
            core_venues=excluded.core_venues,
            prompt_context=excluded.prompt_context,
            ingest_mode=excluded.ingest_mode,
            updated=excluded.updated""",
        (
            preset_key,
            name,
            description,
            db.dump(focus_keywords),
            db.dump(method_keywords),
            db.dump(core_venues),
            prompt_context,
            ingest_mode,
            db.now(),
        ),
    )
    return get_profile(con)
