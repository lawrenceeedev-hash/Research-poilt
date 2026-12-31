import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import analysis_engine as engine
import app
import db
import domain_profiles as dp
import library
import model_api as api
import providers


def make_paper(key, title, abstract="", citations=0, venue="Geophysics", kind="journal"):
    return dict(
        key=key,
        ids=[key],
        title=title,
        kind=kind,
        date="2026-02-01",
        venue=venue,
        authors=["Alice Zhang", "Bob Li"],
        url="https://example.org/" + key.replace(":", "-"),
        pdf="",
        abstract=abstract
        or "This paper investigates neural operators and diffusion priors for high-resolution reconstruction with strong baselines.",
        citations=citations,
        references=["https://openalex.org/W100"],
        concepts=["Deep Learning", "Inverse Problems"],
        extra=[],
    )


class UpgradeSuite(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.root = Path(self.folder.name)
        old_db = db.DB
        db.DB = self.root / "upgrade.sqlite3"
        self.addCleanup(setattr, db, "DB", old_db)
        self.addCleanup(self.folder.cleanup)
        with patch.dict(os.environ, RP_TEST="1"):
            self.client = TestClient(app.app, headers={"X-Pilot": "1"}).__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)

    def test_domain_profiles_and_preset_switch(self):
        r = self.client.get("/api/profile")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual(body["profile"]["preset_key"], "seismic_ai")
        self.assertEqual(body["profile"]["name"], "智能地震勘探处理")
        self.assertEqual(body["profile"]["ingest_mode"], "direct")
        self.assertGreaterEqual(len(body["presets"]), 3)

        # Switch to general CS & AI preset with feed replacement
        r2 = self.client.post(
            "/api/profile",
            json={
                "preset_key": "general_cs_ai",
                "apply_preset": True,
                "replace_feeds": True,
            },
        )
        self.assertEqual(r2.status_code, 200, r2.text)
        self.assertEqual(r2.json()["profile"]["preset_key"], "general_cs_ai")
        enabled_feeds = [f for f in r2.json()["feeds"] if f["enabled"]]
        self.assertTrue(any("reasoning" in f["query"] for f in enabled_feeds))

        # Switch back to seismic_ai preset
        r3 = self.client.post(
            "/api/profile",
            json={
                "preset_key": "seismic_ai",
                "apply_preset": True,
                "replace_feeds": True,
            },
        )
        self.assertEqual(r3.status_code, 200)
        self.assertEqual(r3.json()["profile"]["name"], "智能地震勘探处理")

    def test_citations_importance_fts_and_briefing(self):
        pid = self.client.post(
            "/api/project",
            json={"pid": 0, "name": "高分辨率重建", "goal": "neural operator diffusion reconstruction"},
        ).json()
        with db.database() as con:
            library.store(
                con,
                make_paper(
                    "10.1000/high",
                    "Neural operator diffusion for seismic reconstruction",
                    citations=240,
                    venue="Geophysics",
                ),
                "OpenAlex",
                [dict(id=1, name="超分")],
                [],
                True,
            )
            library.store(
                con,
                make_paper(
                    "10.1000/low",
                    "A simple baseline note",
                    abstract="Minimal baseline study without major citations or benchmark gains.",
                    citations=2,
                    venue="Workshop",
                    kind="preprint",
                ),
                "arXiv",
                [],
                [],
                False,
            )

        res = self.client.get(f"/api/papers?pid={pid}&sort=importance").json()
        self.assertEqual(res["total"], 2)
        self.assertEqual(res["items"][0]["citations"], 240)
        self.assertGreater(res["items"][0]["importance"], res["items"][1]["importance"])
        self.assertEqual(res["items"][0]["tier"], "must_read")

        # FTS5 / query filtering
        search = self.client.get(f"/api/papers?q=Neural%20operator&pid={pid}").json()
        self.assertEqual(search["total"], 1)
        self.assertIn("Neural operator", search["items"][0]["title"])

        # Briefing endpoint
        brief = self.client.get(f"/api/briefing?pid={pid}").json()
        self.assertEqual(brief["stats"]["total_papers"], 2)
        self.assertEqual(len(brief["must_read"]), 2)
        self.assertEqual(brief["classics"][0]["citations"], 240)

        # Paper detail endpoint
        wid = res["items"][0]["id"]
        detail = self.client.get(f"/api/paper/{wid}?pid={pid}").json()
        self.assertEqual(detail["id"], wid)
        self.assertEqual(detail["versions"][0]["citations"], 240)

    def test_direct_ingest_mode_in_run_source(self):
        self.client.post(
            "/api/feed",
            json={"name": "AI Reasoning", "query": "reasoning benchmark"},
        )
        with db.database() as con:
            feeds = db.rows(con, "select * from feed where name='AI Reasoning'")
        cfg = dict(period=12, priority=2)
        item = make_paper(
            "10.1000/direct1",
            "Reasoning benchmark for autonomous agents",
            abstract="We build a reasoning benchmark for evaluating planning.",
            citations=15,
            venue="ICLR",
        )
        with patch.object(library, "fetch", return_value=([item], "")):
            found = library.run_source("OpenAlex", feeds, [], cfg, True, "")
        self.assertEqual(len(found), 1)
        papers = self.client.get("/api/papers").json()
        self.assertEqual(papers["total"], 1)

    def test_synthesis_direction_and_privacy_guard(self):
        pid = self.client.post(
            "/api/project",
            json={"pid": 0, "name": "课题A", "goal": "解决低信噪比退化泛化"},
        ).json()
        with db.database() as con:
            w1 = library.store(
                con,
                make_paper("10.1000/p1", "Method A for noisy reconstruction", citations=50),
                "OpenAlex",
                [],
                [],
                False,
            )
            w2 = library.store(
                con,
                make_paper("10.1000/p2", "Method B with physics guidance", citations=80),
                "OpenAlex",
                [],
                [],
                False,
            )

        # Local mode preview should return empty project options (never leak private context)
        prev = self.client.post(
            "/api/synthesis",
            json={"op": "preview", "pid": pid, "work_ids": [w1, w2]},
        ).json()
        self.assertEqual(len(prev["papers"]), 2)
        self.assertEqual(prev["options"], [])

        # Enable review mode and confirm project goal appears in preview
        self.client.post(
            "/api/project",
            json={
                "pid": pid,
                "name": "课题A",
                "goal": "解决低信噪比退化泛化",
                "cloud_mode": "review",
            },
        )
        prev2 = self.client.post(
            "/api/synthesis",
            json={"op": "preview", "pid": pid, "work_ids": [w1, w2]},
        ).json()
        self.assertEqual(len(prev2["options"]), 1)

        mock_answer = {
            "title": "低信噪比重建路线对比",
            "landscape": "P1 侧重纯数据驱动，P2 引入物理先验。",
            "matrix": [
                {
                    "paper_ref": "P1",
                    "title": "Method A",
                    "problem": "高噪退化",
                    "core_method": "扩散去噪",
                    "datasets_baselines": "合成数据集",
                    "key_result": "材料未报告",
                    "limitation": "缺乏物理约束",
                },
                {
                    "paper_ref": "P2",
                    "title": "Method B",
                    "problem": "物理一致性",
                    "core_method": "物理引导生成",
                    "datasets_baselines": "公开基准",
                    "key_result": "材料未报告",
                    "limitation": "推理步数高",
                },
            ],
            "gaps": [
                {
                    "gap": "缺少在极低信噪比下的高效物理引导推理",
                    "evidence_refs": ["P1", "P2"],
                    "why_important": "直接决定真实工区/实测场景可用性",
                }
            ],
            "directions": [
                {
                    "title": "少步数物理一致性后验采样",
                    "priority": "高",
                    "rationale": "结合 P1 的去噪能力与 P2 的物理约束，对齐 G 课题目标",
                    "minimal_experiment": "固定同一噪声测试集，对比 10 步与 100 步采样误差",
                    "risks": "物理算子不准时可能引入伪影",
                    "paper_refs": ["P1", "P2"],
                    "project_refs": ["G"],
                }
            ],
        }
        with patch.object(api, "call", return_value=(mock_answer, {"total_tokens": 500})):
            created = self.client.post(
                "/api/synthesis",
                json={
                    "op": "run",
                    "pid": pid,
                    "work_ids": [w1, w2],
                    "question": "下一步该怎么做？",
                    "selected": prev2["options"],
                    "revision": prev2["revision"],
                },
            )
        self.assertEqual(created.status_code, 200, created.text)
        body = created.json()
        self.assertEqual(body["title"], "低信噪比重建路线对比")
        self.assertEqual(len(body["data"]["matrix"]), 2)
        self.assertEqual(len(body["data"]["directions"]), 1)

        # Persisted in list
        listed = self.client.get(f"/api/synthesis?pid={pid}").json()
        self.assertEqual(len(listed), 1)

    def test_citation_import_endpoint(self):
        item = make_paper("10.1000/imported", "Imported foundational work", citations=512)
        r = self.client.post("/api/citations/import", json={"item": item})
        self.assertEqual(r.status_code, 200, r.text)
        wid = r.json()["work_id"]
        detail = self.client.get(f"/api/paper/{wid}").json()
        self.assertEqual(detail["citations"], 512)

    def test_nested_topics_membership_and_standalone_notes(self):
        # Create parent topic and child topic
        parent = self.client.post(
            "/api/topics",
            json={
                "op": "save",
                "name": "人工智能地震处理",
                "query": "",
                "description": "根主题",
                "keywords": ["diffusion", "neural"],
                "venues": ["Geophysics"],
                "color": "#165b55",
            },
        ).json()
        pid = parent["id"]
        child = self.client.post(
            "/api/topics",
            json={
                "op": "save",
                "name": "子方向：扩散重建",
                "parent_id": pid,
                "query": "seismic diffusion",
                "keywords": ["reconstruction"],
            },
        ).json()
        cid = child["id"]

        with db.database() as con:
            wid = library.store(
                con,
                make_paper("10.1000/nested", "Diffusion seismic reconstruction", citations=42),
                "OpenAlex",
                [],
                [],
                False,
            )

        # Assign paper to child topic; parent topic should aggregate it automatically
        res = self.client.post(
            "/api/paper/topics", json={"work_id": wid, "topic_ids": [cid]}
        )
        self.assertEqual(res.status_code, 200)
        parent_papers = self.client.get(f"/api/papers?topic={pid}").json()
        self.assertEqual(parent_papers["total"], 1)

        # Save standalone paper note without any project
        note_res = self.client.post(
            "/api/paper/note",
            json={"work_id": wid, "state": "已读", "fav": True, "content": "核心思路很清晰"},
        )
        self.assertEqual(note_res.status_code, 200)
        detail = self.client.get(f"/api/paper/{wid}").json()
        self.assertEqual(detail["note"], "核心思路很清晰")
        self.assertEqual(detail["state"], "已读")
        self.assertEqual(detail["fav"], 1)

        # Delete child topic should keep paper intact
        del_res = self.client.post("/api/topics", json={"op": "delete", "id": cid})
        self.assertEqual(del_res.status_code, 200)
        all_papers = self.client.get("/api/papers").json()
        self.assertEqual(all_papers["total"], 1)

    def test_topic_trackers_github_scholar_rg_and_import(self):
        import trackers

        t_res = self.client.post(
            "/api/topics", json={"op": "save", "name": "核心团队追踪", "query": ""}
        ).json()
        tid = t_res["id"]

        # 1. Mock GitHub tracker
        gh_items = [
            dict(
                external_id="repo:1",
                kind="repo",
                title="stanford-sep/seismic-diffusion",
                summary="Open-source seismic diffusion toolkit",
                url="https://github.com/stanford-sep/seismic-diffusion",
                published_at="2026-02-10T10:00:00",
                metrics=dict(stars=320, language="Python"),
            )
        ]
        with patch.object(
            trackers,
            "_fetch_github",
            return_value=({"profile_url": "https://github.com/stanford-sep"}, gh_items),
        ):
            r_gh = self.client.post(
                "/api/trackers",
                json={
                    "op": "create",
                    "feed_id": tid,
                    "name": "Stanford SEP",
                    "kind": "github",
                    "target": "https://github.com/stanford-sep",
                },
            )
            self.assertEqual(r_gh.status_code, 200, r_gh.text)

        # 2. Mock ResearchGate tracker with linked OpenAlex scholar paper
        paper_payload = make_paper(
            "10.1000/rg-paper", "Scholar latest seismic foundation model", citations=35
        )
        rg_items = [
            dict(
                external_id="paper:10.1000/rg-paper",
                kind="paper",
                title=paper_payload["title"],
                summary="Abstract preview",
                url=paper_payload["url"],
                published_at="2026-02-18",
                metrics=dict(citations=35, venue="Geophysics"),
                payload=paper_payload,
            )
        ]
        with patch.object(
            trackers,
            "_fetch_scholar",
            return_value=({"display_name": "Prof. X", "cited_by_count": 4200, "h_index": 32}, rg_items),
        ):
            r_rg = self.client.post(
                "/api/trackers",
                json={
                    "op": "create",
                    "feed_id": tid,
                    "name": "Prof. X (RG)",
                    "kind": "researchgate",
                    "target": "https://www.researchgate.net/profile/Prof-X",
                    "scholar_query": "Prof X",
                },
            )
            self.assertEqual(r_rg.status_code, 200, r_rg.text)

        # List trackers and items for this topic
        listed = self.client.get(f"/api/trackers?topic={tid}").json()
        self.assertEqual(len(listed["trackers"]), 2)
        self.assertEqual(len(listed["items"]), 2)

        # Import scholar paper from tracker item directly into the topic
        paper_item = next(i for i in listed["items"] if i["kind"] == "paper")
        imp = self.client.post(
            "/api/trackers/import", json={"item_id": paper_item["id"], "topic_id": tid}
        )
        self.assertEqual(imp.status_code, 200, imp.text)
        topic_papers = self.client.get(f"/api/papers?topic={tid}").json()
        self.assertEqual(topic_papers["total"], 1)
        self.assertEqual(topic_papers["items"][0]["title"], paper_payload["title"])

    def test_pdf_reader_figures_and_multi_agent_chat(self):
        import base64
        import pymupdf
        import paper_reader as reader

        old_home = db.HOME
        db.HOME = self.root / "rp_home"
        self.addCleanup(setattr, db, "HOME", old_home)

        with db.database() as con:
            wid = library.store(
                con,
                make_paper("10.1000/pdf1", "Wave equation diffusion solver", citations=95),
                "OpenAlex",
                [],
                [],
                False,
            )
            eid = con.execute(
                "select id from edition where work_id=?", (wid,)
            ).fetchone()[0]

        # Build a real PDF with text and an embedded PNG figure >= 180x120
        pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 240, 160), 0)
        pix.clear_with(220)
        img_bytes = pix.tobytes("png")
        pdf_path = self.root / "sample.pdf"
        with pymupdf.open() as doc:
            page = doc.new_page()
            page.insert_text((40, 60), "Equation 1: Loss = ||y - Ax||_2^2 + lambda R(x)")
            page.insert_image(pymupdf.Rect(40, 90, 280, 250), stream=img_bytes)
            doc.save(pdf_path)

        prep = self.client.post(
            "/api/reader/pdf",
            json={"edition_id": eid, "local_path": str(pdf_path)},
        )
        self.assertEqual(prep.status_code, 200, prep.text)
        info = prep.json()
        self.assertTrue(info["ready"])
        self.assertEqual(info["page_count"], 1)
        self.assertGreaterEqual(len(info["figures"]), 1)

        # Configure agent settings
        cfg_res = self.client.post(
            "/api/agent-config",
            json={
                "default_backend": "codex",
                "codex_cmd": "codex.cmd",
                "codex_model": "gpt-6.3-astra",
                "agy_cmd": "agy",
                "agy_model": "gemini-4-neon-high",
            },
        )
        self.assertEqual(cfg_res.status_code, 200, cfg_res.text)
        self.assertEqual(cfg_res.json()["default_backend"], "codex")

        # Ask via mocked Codex CLI with crop image + LaTeX + figure reply
        crop_b64 = "data:image/png;base64," + base64.b64encode(img_bytes).decode("ascii")
        fig_url = info["figures"][0]["url"]
        reply_md = f"核心损失函数如下：\n\n$$\\mathcal{{L}}(x) = \\|y - Ax\\|_2^2$$\n\n![论文原图]({fig_url})"
        with patch.object(reader, "_call_codex_cli", return_value=(reply_md, "gpt-6.3-astra")) as m_codex:
            ans = self.client.post(
                "/api/reader/chat",
                json={
                    "work_id": wid,
                    "edition_id": eid,
                    "backend": "codex",
                    "question": "解释公式1和这张图",
                    "page": 1,
                    "quote": "Loss = ||y - Ax||_2^2",
                    "image_data_url": crop_b64,
                },
            )
            self.assertEqual(ans.status_code, 200, ans.text)
            m_codex.assert_called_once()
            msgs = ans.json()["messages"]
            self.assertEqual(len(msgs), 2)
            self.assertEqual(len(msgs[0]["images"]), 1)
            self.assertIn("\\mathcal{L}", msgs[1]["content"])

        # Ask via mocked Antigravity CLI
        with patch.object(reader, "_call_agy_cli", return_value=("行内公式 $E = mc^2$ 解析完成。", "gemini-4-neon-high")):
            ans2 = self.client.post(
                "/api/reader/chat",
                json={
                    "work_id": wid,
                    "edition_id": eid,
                    "backend": "agy",
                    "question": "继续解释正则项",
                    "page": 1,
                },
            )
            self.assertEqual(ans2.status_code, 200, ans2.text)
            self.assertEqual(len(ans2.json()["messages"]), 4)

    def test_cached_pdf_direct_review_ai_ranking_and_auto_enqueue(self):
        import backfill
        import pymupdf

        old_home = db.HOME
        db.HOME = self.root / "rp_home2"
        self.addCleanup(setattr, db, "HOME", old_home)

        with db.database() as con:
            w_high_cites = library.store(
                con,
                make_paper("10.1000/unrev", "Unreviewed high citation paper", citations=80),
                "OpenAlex",
                [],
                [],
                False,
            )
            w_pdf = library.store(
                con,
                make_paper("10.1000/withpdf", "Reviewed fulltext diffusion paper", citations=12),
                "OpenAlex",
                [],
                [],
                False,
            )
            eid_pdf = con.execute(
                "select id from edition where work_id=?", (w_pdf,)
            ).fetchone()[0]

        # Before AI review, unreviewed papers are capped at <= 55 importance
        before = self.client.get("/api/papers?sort=importance").json()["items"]
        for it in before:
            self.assertLessEqual(it["importance"], 55)

        # Attach a real PDF with > 1000 chars text
        pdf_path = self.root / "fulltext.pdf"
        body_text = (
            "The method adds an observation constraint to the diffusion model. "
            "Compared with the baseline the test SNR improved by 2.7 dB. "
        ) * 14
        with pymupdf.open() as doc:
            pg = doc.new_page()
            pg.insert_textbox(pymupdf.Rect(40, 40, 550, 780), body_text, fontsize=10)
            doc.save(pdf_path)

        self.client.post(
            "/api/reader/pdf",
            json={"edition_id": eid_pdf, "local_path": str(pdf_path)},
        )
        detail = self.client.get(f"/api/paper/{w_pdf}").json()
        self.assertTrue(detail["versions"][0]["has_cached_pdf"])

        # Direct AI fulltext review via mode="cached_pdf" without re-picking file
        mock_review = dict(
            summary="基于已缓存 PDF 的全文精读总结",
            method="观测一致性扩散模型",
            innovation="显著提升弱反射保真度",
            limitations="推理耗时偏高",
            improvements="少步蒸馏加速",
            rationale="四维均表现优秀",
            scores=dict(novelty=9, rigor=9, usefulness=8, reproduction=8),
            evidence=[dict(source="P1", quote="The method adds an observation constraint")],
            experiments=[],
        )
        with patch.object(api, "call", return_value=(mock_review, {"total_tokens": 300})):
            r = self.client.post(
                "/api/ai",
                json={"op": "manual", "mode": "cached_pdf", "eid": eid_pdf, "revision": 1},
            )
            self.assertEqual(r.status_code, 200, r.text)

        # After AI review, reviewed paper jumps well above unreviewed paper in importance ranking
        after = self.client.get("/api/papers?sort=importance").json()["items"]
        self.assertEqual(after[0]["id"], w_pdf)
        self.assertGreater(after[0]["importance"], 70)
        self.assertLessEqual(after[1]["importance"], 55)

        # Background auto_enqueue_if_needed automatically queues remaining unreviewed paper
        rid = backfill.auto_enqueue_if_needed()
        self.assertIsNotNone(rid)
        with db.database() as con:
            queued = con.execute(
                "select work_id from batch_task where batch_id=?", (rid,)
            ).fetchall()
        self.assertEqual([r[0] for r in queued], [w_high_cites])

    def test_automation_config_and_daily_pipeline(self):
        r = self.client.get("/api/automation")
        self.assertEqual(r.status_code, 200, r.text)
        cfg = r.json()
        self.assertEqual(cfg["daily_enabled"], 1)
        self.assertEqual(cfg["daily_hour"], 8)
        self.assertEqual(cfg["auto_summarize"], 1)

        r2 = self.client.post(
            "/api/automation",
            json={
                "daily_enabled": True,
                "daily_hour": 7,
                "sync_trackers": True,
                "auto_download_oa": True,
                "auto_summarize": True,
                "proxy_prefix": "https://ezproxy.example.edu/login?url=",
            },
        )
        self.assertEqual(r2.status_code, 200, r2.text)
        self.assertEqual(r2.json()["daily_hour"], 7)
        self.assertTrue(r2.json()["proxy_prefix"].startswith("https://ezproxy"))

        with patch.object(library, "launch", return_value=True) as m_launch:
            run_res = self.client.post("/api/daily-run")
            self.assertEqual(run_res.status_code, 200, run_res.text)
            m_launch.assert_called_once_with(force=True, query="", mode="daily")

    def test_opencode_cli_backend_and_json_extraction(self):
        # Verify robust JSON extraction with CLI banner, ANSI codes, LaTeX backslashes, raw newlines, and trailing commas
        raw = "\x1b[36m> plan · deepseek-v4.1-flash\x1b[0m\nHere is the result:\n```json\n{\"ok\": true, \"formula\": \"\\ell_1 + \\sigma\nline2\", \"tags\": [\"denoising\",],}\n```"
        parsed = api._extract_json_object(raw)
        self.assertTrue(parsed["ok"])
        self.assertIn("\\ell_1", parsed["formula"])
        self.assertEqual(parsed["tags"], ["denoising"])

        # Configure opencode_cli without requiring HTTP API key
        cfg = api.configure(
            dict(
                endpoint="",
                model="opencode-go/deepseek-v4.1-flash",
                auth="opencode_cli",
                daily=200,
                threshold=80,
                enabled=1,
            )
        )
        self.assertEqual(cfg["auth"], "opencode_cli")
        self.assertEqual(cfg["endpoint"], "https://cli.local/opencode_cli")
        self.assertIn("available", cfg)

        # Mock CLI subprocess and ensure call() records ai_usage and returns parsed JSON
        class FakeCompleted:
            returncode = 0
            stdout = "> plan · deepseek-v4.1-flash\n{\"summary\":\"CLI测试通过\"}\n"
            stderr = ""

        with (
            patch.object(api, "_find_cli", return_value="C:/fake/opencode.exe"),
            patch("subprocess.run", return_value=FakeCompleted()) as m_run,
        ):
            obj, usage = api.call(cfg, "system prompt", "user prompt", "manual", "s1")
            self.assertEqual(obj["summary"], "CLI测试通过")
            self.assertGreater(usage["total_tokens"], 0)
            called_cmd = m_run.call_args.args[0]
            self.assertIn("--archived", called_cmd)
            self.assertIn("opencode-go/deepseek-v4.1-flash", called_cmd)

    def test_selection_translate_cache_and_chat_model_override(self):
        import base64
        import pymupdf
        import paper_reader as reader

        old_home = db.HOME
        db.HOME = self.root / "rp_home_trans"
        self.addCleanup(setattr, db, "HOME", old_home)

        with db.database() as con:
            wid = library.store(
                con,
                make_paper("10.1000/tr1", "Seismic inversion with neural operators", citations=42),
                "OpenAlex",
                [],
                [],
                False,
            )
            eid = con.execute(
                "select id from edition where work_id=?", (wid,)
            ).fetchone()[0]

        # 1. Agent config custom model presets & merged model_options
        cfg_res = self.client.post(
            "/api/agent-config",
            json={
                "default_backend": "http",
                "model_presets": [
                    {"backend": "http", "model": "deepseek-v4-custom", "label": "DeepSeek Custom"},
                    {"backend": "codex", "model": "gpt-6.3-astra", "label": "Astra"},
                ],
            },
        )
        self.assertEqual(cfg_res.status_code, 200, cfg_res.text)
        cfg_json = cfg_res.json()
        opt_ids = [o["id"] for o in cfg_json["model_options"]]
        self.assertIn("http::deepseek-v4.1-flash", opt_ids)
        self.assertIn("http::deepseek-v4-custom", opt_ids)

        # 2. Selection translate with hyphen cleanup, caching, and force refresh
        with patch.object(
            reader,
            "_call_http_chat",
            return_value=("卷积神经算子用于地震反演。", "deepseek-v4.1-flash"),
        ) as m_tr:
            r1 = self.client.post(
                "/api/reader/translate",
                json={
                    "text": "Convolu-\ntional neural operator for seismic inversion.",
                    "mode": "translate",
                    "work_id": wid,
                    "edition_id": eid,
                    "page": 2,
                    "backend": "http",
                    "model": "deepseek-v4.1-flash",
                },
            )
            self.assertEqual(r1.status_code, 200, r1.text)
            d1 = r1.json()
            self.assertFalse(d1["cached"])
            self.assertEqual(d1["source_text"], "Convolutional neural operator for seismic inversion.")
            self.assertEqual(d1["model"], "deepseek-v4.1-flash")
            self.assertEqual(m_tr.call_count, 1)

            # Second identical call should hit local SQLite cache without calling model
            r2 = self.client.post(
                "/api/reader/translate",
                json={
                    "text": "Convolutional neural operator for seismic inversion.",
                    "mode": "translate",
                    "work_id": wid,
                    "edition_id": eid,
                    "page": 2,
                    "backend": "http",
                    "model": "deepseek-v4.1-flash",
                },
            )
            self.assertEqual(r2.status_code, 200, r2.text)
            self.assertTrue(r2.json()["cached"])
            self.assertEqual(m_tr.call_count, 1)

            # Force re-translate bypasses cache
            r3 = self.client.post(
                "/api/reader/translate",
                json={
                    "text": "Convolutional neural operator for seismic inversion.",
                    "mode": "translate",
                    "work_id": wid,
                    "edition_id": eid,
                    "page": 2,
                    "backend": "http",
                    "model": "deepseek-v4.1-flash",
                    "force": True,
                },
            )
            self.assertEqual(r3.status_code, 200, r3.text)
            self.assertFalse(r3.json()["cached"])
            self.assertEqual(m_tr.call_count, 2)

        # 3. Chat per-request model override & screenshot reuse (retry with another model)
        pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 80, 60), 0)
        pix.clear_with(180)
        crop_b64 = "data:image/png;base64," + base64.b64encode(pix.tobytes("png")).decode("ascii")

        with patch.object(
            reader,
            "_call_http_chat",
            return_value=("Flash 初步解答。", "deepseek-v4.1-flash"),
        ) as m_flash:
            c1 = self.client.post(
                "/api/reader/chat",
                json={
                    "work_id": wid,
                    "edition_id": eid,
                    "backend": "http",
                    "model": "deepseek-v4.1-flash",
                    "question": "解释这张图",
                    "page": 1,
                    "image_data_url": crop_b64,
                },
            )
            self.assertEqual(c1.status_code, 200, c1.text)
            self.assertEqual(m_flash.call_args.kwargs.get("model_override"), "deepseek-v4.1-flash")
            saved_imgs = c1.json()["messages"][0]["images"]
            self.assertEqual(len(saved_imgs), 1)

        with patch.object(
            reader,
            "_call_opencode_chat",
            return_value=("Pro 深度重答。", "opencode-go/deepseek-v4-pro"),
        ) as m_pro:
            c2 = self.client.post(
                "/api/reader/chat",
                json={
                    "work_id": wid,
                    "backend": "opencode",
                    "model": "opencode-go/deepseek-v4-pro",
                    "question": "解释这张图",
                    "page": 1,
                    "existing_images": saved_imgs,
                },
            )
            self.assertEqual(c2.status_code, 200, c2.text)
            self.assertEqual(m_pro.call_args.kwargs.get("model_override"), "opencode-go/deepseek-v4-pro")
            # Ensure the existing crop image path was resolved and passed into the model
            passed_img = m_pro.call_args.args[4]
            self.assertIsNotNone(passed_img)
            self.assertTrue(passed_img.exists())
            self.assertEqual(c2.json()["model"], "opencode-go/deepseek-v4-pro")

        # 4. Verify _call_http_chat includes x-opencode-session for opencode.ai and retries without thinking on HTTP 400
        class FakeResp:
            def __init__(self, status_code, body_dict=None, text=""):
                self.status_code = status_code
                self.headers = {"content-type": "application/json"}
                self._body = body_dict or {}
                self.text = text or json.dumps(self._body)

            def json(self):
                return self._body

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        calls = []

        def fake_post(url, headers=None, json=None, **kwargs):
            calls.append((url, dict(headers or {}), dict(json or {})))
            if len(calls) == 1:
                return FakeResp(400, {"error": {"message": "thinking unsupported"}})
            return FakeResp(
                200,
                {"choices": [{"message": {"content": "翻译成功"}}], "usage": {"total_tokens": 12}},
            )

        with (
            patch.object(api, "key", return_value="test-key"),
            patch("requests.post", side_effect=fake_post),
        ):
            out_txt, out_model = reader._call_http_chat(
                {
                    "endpoint": api.GO,
                    "model": "deepseek-v4.1-flash",
                    "auth": "custom",
                    "protected": "x",
                },
                "sys",
                "hello",
                [],
                None,
                model_override="deepseek-v4.1-flash",
                session_key="translate/1",
            )
            self.assertEqual(out_txt, "翻译成功")
            self.assertEqual(out_model, "deepseek-v4.1-flash")
            self.assertEqual(len(calls), 2)
            self.assertIn("x-opencode-session", calls[0][1])
            self.assertIn("thinking", calls[0][2])
            self.assertNotIn("thinking", calls[1][2])

    def test_undownloaded_pdf_filter_and_counts(self):
        with db.database() as con:
            w1 = library.store(
                con,
                make_paper("10.1000/dl1", "Downloaded seismic paper", citations=60),
                "OpenAlex",
                [],
                [],
                False,
            )
            w2 = library.store(
                con,
                make_paper("10.1000/dl2", "Undownloaded seismic paper", citations=35),
                "OpenAlex",
                [],
                [],
                False,
            )
            e1 = con.execute("select id from edition where work_id=?", (w1,)).fetchone()[0]
            con.execute(
                "insert into paper_pdf(edition_id, rel_path, page_count, figures_json, pages_rel_path, updated) values(?,?,?,?,?,?)",
                (e1, f"pdfs/ed_{e1}.pdf", 10, "[]", "", db.now()),
            )

        res_all = self.client.get("/api/papers?topic=0").json()
        self.assertEqual(res_all["counts"]["downloaded"], 1)
        self.assertEqual(res_all["counts"]["undownloaded"], 1)

        res_undl = self.client.get("/api/papers?topic=0&tier=undownloaded").json()
        self.assertEqual(res_undl["total"], 1)
        self.assertEqual(res_undl["items"][0]["id"], w2)

        res_combo = self.client.get("/api/papers?topic=0&tier=classic&pdf=undownloaded").json()
        self.assertEqual(res_combo["total"], 1)
        self.assertEqual(res_combo["items"][0]["id"], w2)

        res_dl = self.client.get("/api/papers?topic=0&pdf=downloaded").json()
        self.assertEqual(res_dl["total"], 1)
        self.assertEqual(res_dl["items"][0]["id"], w1)

        # Verify /api/reader/pdf/open validates file existence & invokes open/reveal
        import paper_reader as reader

        old_home = db.HOME
        db.HOME = self.root / "rp_open_pdf"
        self.addCleanup(setattr, db, "HOME", old_home)
        pdf_file = reader.media_root() / f"pdfs/ed_{e1}.pdf"
        pdf_file.parent.mkdir(parents=True, exist_ok=True)
        pdf_file.write_bytes(b"%PDF-1.4\n%%EOF\n")

        with patch("os.startfile", create=True) as m_open:
            r_open = self.client.post(
                "/api/reader/pdf/open",
                json={"work_id": w1, "edition_id": e1, "action": "open"},
            )
            self.assertEqual(r_open.status_code, 200, r_open.text)
            self.assertTrue(r_open.json()["ok"])
            m_open.assert_called_once_with(str(pdf_file.resolve()))

        with patch("subprocess.Popen") as m_popen:
            r_rev = self.client.post(
                "/api/reader/pdf/open",
                json={"work_id": w1, "edition_id": e1, "action": "reveal"},
            )
            self.assertEqual(r_rev.status_code, 200, r_rev.text)
            m_popen.assert_called_once_with(["explorer.exe", f"/select,{pdf_file.resolve()}"])

        r_missing = self.client.post(
            "/api/reader/pdf/open",
            json={"work_id": w2, "action": "open"},
        )
        self.assertEqual(r_missing.status_code, 400)


if __name__ == "__main__":
    unittest.main()
