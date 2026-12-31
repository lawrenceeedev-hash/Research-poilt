// End-to-end Electron smoke test for Zotero-style topic literature workspace.
const { _electron } = require("playwright-core");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  assert = require("node:assert/strict");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-smoke-"));
const packagedExe = path.resolve("dist/ResearchPilot/ResearchPilot.exe");
const usePackaged = fs.existsSync(packagedExe);
const venvPython = path.resolve(".venv/Scripts/python.exe");
const pythonBin =
  process.env.RP_PYTHON || (fs.existsSync(venvPython) ? venvPython : "python");

const env = {
  ...process.env,
  RESEARCHPILOT_HOME: dir,
  RP_TEST: "1",
  RP_PYTHON: pythonBin,
  ELECTRON_RUN_AS_NODE: "",
};

const seed = `
import db, library, trackers, paper_reader, test_ai, pymupdf
from pathlib import Path
db.init()
with db.database() as con:
    wid = library.store(con, dict(
        key='10.1000/p1', title='Seismic diffusion reconstruction benchmark',
        authors=['Alice Zhang', 'Bob Li'], date='2026-01-15', venue='Geophysics',
        url='https://example.org/p1', pdf='', abstract=test_ai.item['abstract'],
        kind='journal', ids=['10.1000/p1'], citations=185, references=[], concepts=['Diffusion', 'Seismic'], extra=[]
    ), 'OpenAlex', [dict(id=1, name='超分辨率')], [], True)
    eid = con.execute("select id from edition where work_id=?", (wid,)).fetchone()[0]
    library.store(con, dict(
        key='10.1000/p2', title='Physics-informed bandwidth extension network',
        authors=['Carol Wu'], date='2025-11-10', venue='IEEE TGRS',
        url='https://example.org/p2', pdf='', abstract=test_ai.item['abstract'],
        kind='journal', ids=['10.1000/p2'], citations=62, references=[], concepts=['Bandwidth Extension'], extra=[]
    ), 'OpenAlex', [dict(id=2, name='拓频')], [], False)
    row = trackers.create_tracker(con, dict(
        feed_id=1, name='Stanford SEP', kind='github', target='stanford-sep',
        note='勘探地震成像与开源工具链'
    ))
    trackers._save_items(con, row['id'], [dict(
        external_id='repo:101', kind='repo', title='stanford-sep/seismic-diffusion',
        summary='Open-source diffusion priors for seismic trace interpolation and denoising.',
        url='https://github.com/stanford-sep/seismic-diffusion',
        published_at='2026-02-20T09:30:00', metrics=dict(stars=412, language='Python')
    )])
    rg = trackers.create_tracker(con, dict(
        feed_id=1, name='Prof. Tariq Alkhalifah (RG)', kind='researchgate',
        target='https://www.researchgate.net/profile/Tariq-Alkhalifah',
        scholar_query='Tariq Alkhalifah', note='物理引导地震反演专家'
    ))
    trackers._save_items(con, rg['id'], [dict(
        external_id='paper:10.1000/rg9', kind='paper', title='Foundation models for exploration geophysics',
        summary='A comprehensive review of self-supervised seismic foundation models.',
        url='https://doi.org/10.1000/rg9', published_at='2026-02-18',
        metrics=dict(citations=48, venue='Geophysics'),
        payload=dict(
            key='10.1000/rg9', ids=['10.1000/rg9'], title='Foundation models for exploration geophysics',
            kind='journal', date='2026-02-18', venue='Geophysics', authors=['Tariq Alkhalifah'],
            url='https://doi.org/10.1000/rg9', pdf='', abstract=test_ai.item['abstract'],
            citations=48, references=[], concepts=['Foundation Models'], extra=[]
        )
    )])
# Generate a 3-page sample PDF with equations and an embedded diagram for continuous scroll reader E2E
pdf_file = Path(db.HOME) / "seed_paper.pdf"
pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 320, 180), 0)
pix.clear_with(235)
with pymupdf.open() as doc:
    pg1 = doc.new_page()
    pg1.insert_text((48, 72), "Seismic Diffusion Reconstruction Benchmark", fontsize=16)
    pg1.insert_text((48, 108), "Equation (1): L(theta) = E[ || epsilon - epsilon_theta(x_t, t, y) ||^2 ]", fontsize=12)
    pg1.insert_textbox(
        pymupdf.Rect(48, 130, 540, 430),
        "The method adds an observation constraint to the diffusion model. "
        "Compared with the baseline the test SNR improved by 2.7 dB. " * 14,
        fontsize=9,
    )
    pg1.insert_image(pymupdf.Rect(48, 450, 368, 630), stream=pix.tobytes("png"))
    pg2 = doc.new_page()
    pg2.insert_text((48, 72), "Section 2: Experimental Setup and Baselines", fontsize=15)
    pg2.insert_text((48, 110), "Page 2 continuous scroll verification content.", fontsize=11)
    pg3 = doc.new_page()
    pg3.insert_text((48, 72), "Section 3: Ablation Study and Limitations", fontsize=15)
    pg3.insert_text((48, 110), "Page 3 continuous scroll verification content.", fontsize=11)
    doc.save(pdf_file)
paper_reader.prepare_pdf(eid, local_path=str(pdf_file))
`;
require("node:child_process").execFileSync(pythonBin, ["-c", seed], { env });

const mock = require("node:http").createServer(async (req, res) => {
  if (req.url === "/mock-ieee-stamp") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<html><body><h3>Mock IEEE Stamp Viewer</h3><iframe src="/mock-ieee.pdf"></iframe></body></html>');
    return;
  }
  if (req.url === "/mock-ieee.pdf") {
    const pdfBuf = fs.readFileSync(path.join(dir, "seed_paper.pdf"));
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", String(pdfBuf.length));
    res.end(pdfBuf);
    return;
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  const message = JSON.parse(body);
  const sys = message.messages[0].content || "";
  const usr =
    typeof message.messages[message.messages.length - 1].content === "string"
      ? message.messages[message.messages.length - 1].content
      : "multimodal";
  let content;
  if (usr.includes("Connection test")) {
    content = JSON.stringify({ ok: true });
  } else if (sys.includes("科研论文辅助阅读助手")) {
    content = [
      "### 核心公式解析",
      "",
      "论文第 1 页的扩散去噪目标函数可写作：",
      "",
      "$$\\mathcal{L}(\\theta) = \\mathbb{E}_{t, x_0, \\epsilon} \\left[ \\left\\| \\epsilon - \\epsilon_\\theta(x_t, t, y) \\right\\|_2^2 \\right]$$",
      "",
      "其中 $y = Ax + n$ 表示观测地震道，$\\epsilon_\\theta$ 为条件噪声预测网络。",
      "",
      "下方引用本论文提取的原图辅助对照：",
      "",
      "![论文第1页提取图表](/media/figures/ed_1/p1_fig1.png)",
    ].join("\n");
  } else {
    content = JSON.stringify({
      summary: "引入观测约束的扩散地震重建基准，信噪比提升 2.7 dB。",
      method: "在扩散反向采样步中引入物理观测一致性投影。",
      innovation: "相对传统去噪网络显著提升高频弱反射保真度。",
      limitations: "推理步数较多，实测工区泛化需进一步检验。",
      improvements: "可结合蒸馏或少步采样加速。",
      rationale: "方法增量明确且具备对照实验支撑。",
      scores: { novelty: 9, rigor: 8, usefulness: 8, reproduction: 8 },
      structured: {
        problem: "低信噪比地震道高分辨率重建",
        core_idea: "观测一致性约束扩散采样",
        datasets: ["Synthetic", "Field Gather"],
        baselines: ["UNet", "DDPM"],
        key_metrics: "SNR +2.7 dB",
        open_gap: "多步采样耗时与跨工区泛化",
        tags: ["Diffusion", "Seismic"],
      },
      evidence: [
        { source: "P1", quote: "The method adds an observation constraint" },
      ],
      experiments: [],
    });
  }
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: { total_tokens: 280 },
    }),
  );
});

let b, t;
async function boot() {
  const launchOpts = usePackaged
    ? { executablePath: packagedExe, args: [], env, timeout: 30000 }
    : { executablePath: require("electron"), args: ["."], env, timeout: 30000 };
  b = await _electron.launch(launchOpts);
  t = await b.firstWindow({ timeout: 20000 });
  await t.emulateMedia({ colorScheme: null });
  await t.waitForSelector(".z-sidebar", { timeout: 10000 });
  assert.equal(t.url(), "pilot://app/");
}

(async () => {
  try {
    await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
    await boot();
    const errs = [];
    t.on("pageerror", (err) => errs.push(String(err)));
    t.on("response", (r) => {
      if (r.status() >= 400) errs.push(r.url() + " " + r.status());
    });
    t.setDefaultTimeout(6000);

    const shotDir = process.env.RP_SHOTS || "";
    const snap = async (name) => {
      if (shotDir) {
        fs.mkdirSync(shotDir, { recursive: true });
        await t.screenshot({ path: path.join(shotDir, name + ".png") });
      }
    };

    // 1. Configure mock model via Settings modal & verify Download Hub + Daily Automation tabs
    await t.locator(".z-sidebar").getByText("AI 模型与系统设置").click();
    await t
      .getByLabel("API 地址（HTTPS 或本机 HTTP）")
      .fill("http://127.0.0.1:" + mock.address().port + "/v1");
    await t.getByLabel("模型 ID").fill("local-mock");
    await t.getByLabel("认证方式").selectOption("none");
    await t.getByRole("button", { name: "保存模型配置" }).click();
    await t.getByText("模型配置已保存").waitFor();
    await t.getByText("下载入口与高校认证").click();
    await t.getByRole("button", { name: "一键静默补齐库内 PDF" }).waitFor();
    await t.getByText("每日自动更新").click();
    await t.getByRole("button", { name: "立即执行今日全量更新" }).waitFor();
    await t.getByRole("button", { name: "关闭" }).click();

    // 2. Select topic in Zotero sidebar & run direct AI fulltext review using cached PDF (no file picker!)
    await t.locator(".z-tree").getByText("地震数据超分辨率").click();
    await t.getByRole("button", { name: "AI 全文精读总结（已缓存 PDF）" }).click();
    await t.getByText("引入观测约束的扩散地震重建基准").first().waitFor();
    await snap("z01_topic_papers_light");

    // 3. Switch to 专家与动态 tab and import a scholar paper from ResearchGate tracker
    await t.locator(".mid-tabs").getByText("专家与动态").click();
    await t.getByText("Stanford SEP").first().waitFor();
    await t.getByText("Prof. Tariq Alkhalifah (RG)").first().waitFor();
    await snap("z02_topic_trackers_light");
    await t.getByRole("button", { name: "导入主题库" }).first().click();
    await t.getByText("论文已导入当前主题库").waitFor();

    // 4. Write standalone reading note (no project needed!)
    await t.locator(".detail-tabs").getByText("阅读笔记").click();
    await t.locator("textarea").fill("值得重点复现其观测投影步骤。");
    await t.getByRole("button", { name: "保存阅读笔记" }).click();
    await t.getByText("阅读状态与笔记已保存").waitFor();

    // 5. Create a custom nested subtopic in Zotero tree
    await t.locator(".z-topics-wrap").getByTitle("新建论文主题").click();
    await t.getByLabel("主题名称 *").fill("基础模型与反演");
    await t.getByRole("button", { name: "创建主题" }).click();
    await t.getByText("主题已创建").waitFor();

    // 6. Enter Fullscreen Continuous-Scroll PDF Reader + AI Q&A mode
    await t.locator(".z-tree").getByText("地震数据超分辨率").click();
    await t.locator(".mid-tabs").getByText("论文列表").click();
    await t.locator(".z-mid-col").getByText("Seismic diffusion reconstruction benchmark").first().click();
    await t.getByRole("button", { name: "全屏读论文 & 问 AI" }).click();
    await t.waitForSelector(".pdf-page-stage[data-page='3']", { timeout: 10000 });
    const stageCount = await t.locator(".pdf-page-stage").count();
    assert.equal(stageCount, 3);
    await t.getByText("推导并解释当前页的核心数学公式与符号含义").click();
    await t.waitForSelector(".rich-md .katex-display", { timeout: 8000 });
    await t.waitForSelector('.rich-md img[src*="/media/figures/"]', { timeout: 8000 });
    const imgLoaded = await t
      .locator('.rich-md img[src*="/media/figures/"]')
      .evaluate((img) => img.complete && img.naturalWidth > 0);
    assert.equal(imgLoaded, true);
    await snap("r01_fullscreen_reader_light");
    await t.getByRole("button", { name: "返回文献库" }).click();

    // 7. Test SILENT background campus auto-fetch against simulated IEEE stamp.jsp iframe (no popup shown!)
    await t.locator(".z-tree").getByText("地震信号拓频").click();
    await t.locator(".z-mid-col").getByText("Physics-informed bandwidth extension network").first().click();
    await t.getByRole("button", { name: "全屏读论文 & 问 AI" }).click();
    await t.getByRole("button", { name: "内置静默下载" }).first().waitFor();
    const campusRes = await t.evaluate(
      async (url) =>
        await window.desktop.campusFetchPdf(2, url, "Mock IEEE Paper", {
          silent: true,
          timeoutMs: 10000,
        }),
      "http://127.0.0.1:" + mock.address().port + "/mock-ieee-stamp",
    );
    assert.equal(campusRes.ok, true);
    assert.equal(campusRes.silent, true);
    assert.equal(campusRes.info.ready, true);
    assert.equal(campusRes.info.page_count, 3);
    await t.getByRole("button", { name: "返回文献库" }).click();

    // 8. Dark theme visual check
    await t.locator(".z-tree").getByText("地震数据超分辨率").click();
    await t.locator(".z-mid-col").getByText("Seismic diffusion reconstruction benchmark").first().click();
    await t.getByRole("button", { name: "暗色" }).click();
    await t.getByRole("button", { name: "暗色", pressed: true }).waitFor();
    await t.getByRole("button", { name: "全屏读论文 & 问 AI" }).click();
    await t.waitForSelector(".pdf-text-layer span", { timeout: 10000 });
    await t.waitForSelector(".rich-md .katex-display", { timeout: 8000 });
    await snap("r02_fullscreen_reader_dark");

    assert.equal(
      await t.evaluate(() => document.body.scrollWidth <= innerWidth),
      true,
    );
    assert.deepEqual(errs, []);
    console.log("Fullscreen PDF Reader + KaTeX + Images + Zotero Workspace E2E PASS");
  } finally {
    mock.close();
    if (b) await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
