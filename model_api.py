"""OpenAI-compatible streaming transport. Credentials stay in the worker."""

import base64
import ctypes
import json
import os
import shutil
import subprocess
import tempfile
import time
import uuid
import re
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import getproxies
import requests
import db

GO = "https://opencode.ai/zen/go/v1/chat/completions"
MODEL = "deepseek-v4.1-flash"
CLI_AUTHS = ("opencode_cli", "codex_cli", "agy_cli")
AUTH_FILE = Path.home() / ".local/share/opencode/auth.json"
ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def _has_go_auth_file():
    try:
        if os.environ.get("OPENCODE_GO_API_KEY"):
            return True
        if AUTH_FILE.exists():
            return bool(json.loads(AUTH_FILE.read_text("utf8")).get("opencode-go", {}).get("key"))
    except Exception:
        pass
    return False


def _find_cli(auth_kind: str) -> str:
    candidates = {
        "opencode_cli": ("opencode", "opencode.cmd", "opencode.exe"),
        "codex_cli": ("codex.cmd", "codex", "codex.exe"),
        "agy_cli": ("agy", "agy.exe", "agy.cmd"),
    }.get(auth_kind, ())
    for c in candidates:
        found = shutil.which(c)
        if found:
            return found
    return ""


def available_backends():
    return dict(
        go_cred=_has_go_auth_file(),
        opencode_cli=bool(_find_cli("opencode_cli")),
        codex_cli=bool(_find_cli("codex_cli")),
        agy_cli=bool(_find_cli("agy_cli")),
    )


def _cli_env():
    env = os.environ.copy()
    env.setdefault("NO_COLOR", "1")
    env.setdefault("FORCE_COLOR", "0")
    env.setdefault("PYTHONUTF8", "1")
    if not (env.get("HTTPS_PROXY") or env.get("https_proxy") or env.get("HTTP_PROXY") or env.get("http_proxy")):
        try:
            proxies = getproxies()
            hp = proxies.get("http") or ""
            sp = proxies.get("https") or hp
            if hp:
                env["HTTP_PROXY"] = hp
                env["http_proxy"] = hp
            if sp:
                env["HTTPS_PROXY"] = sp
                env["https_proxy"] = sp
        except Exception:
            pass
    return env


def _repair_json_text(text: str) -> str:
    """Fix common LLM JSON glitches in scientific papers (LaTeX backslashes, trailing commas)."""
    s = re.sub(r'\\(?!["\\/bfnrtu])', r"\\\\", text)
    s = re.sub(r",\s*([}\]])", r"\1", s)
    return s


def _extract_json_object(raw_text: str):
    cleaned = ANSI_RE.sub("", raw_text or "").strip()
    cleaned = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", cleaned, flags=re.I).strip()
    candidates = [cleaned, _repair_json_text(cleaned)]
    dec = json.JSONDecoder(strict=False)
    for cand in candidates:
        try:
            obj = json.loads(cand, strict=False)
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
        best = None
        best_span = -1
        for m in re.finditer(r"\{", cand):
            start = m.start()
            try:
                obj, end = dec.raw_decode(cand, start)
                if isinstance(obj, dict) and (end - start) > best_span:
                    best = obj
                    best_span = end - start
            except Exception:
                continue
        if best is not None:
            return best
    preview = re.sub(r"\s+", " ", cleaned)[:90]
    raise Problem(
        f"模型返回内容不是合法 JSON（{preview or '空回复'}），已可重试"
    )


def _call_cli(cfg, system, source, purpose):
    auth_kind = cfg["auth"]
    exe = _find_cli(auth_kind)
    if not exe:
        label = {
            "opencode_cli": "OpenCode CLI (opencode)",
            "codex_cli": "Codex CLI (codex)",
            "agy_cli": "Antigravity CLI (agy)",
        }.get(auth_kind, auth_kind)
        raise Problem(f"本机未检测到 {label}，请检查 PATH 或切换其他模型后端")

    combined = (
        "[STRICT READ-ONLY JSON MODE]\n"
        "Do NOT call any tools, do NOT inspect or modify any files, do NOT run shell commands.\n"
        "Return ONLY one valid JSON object that strictly follows the schema below. "
        "No markdown fences, no commentary before or after the JSON.\n\n"
        f"{system}\n\n"
        "[INPUT]\n"
        f"{source}\n"
    )
    timeout = 90 if purpose == "test" else 180
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    env = _cli_env()

    with tempfile.TemporaryDirectory(prefix="rp_cli_") as tmpdir:
        tmp_path = Path(tmpdir)
        if auth_kind == "opencode_cli":
            model_id = (cfg.get("model") or "opencode-go/deepseek-v4.1-flash").strip()
            if "/" not in model_id:
                model_id = "opencode-go/" + model_id
            cmd = [exe, "run", "--agent", "plan", "--archived", "-m", model_id]
            proc_input = combined
        elif auth_kind == "codex_cli":
            out_file = tmp_path / "out.txt"
            cmd = [exe, "exec", "-", "-s", "read-only", "--skip-git-repo-check", "-o", str(out_file)]
            model_id = (cfg.get("model") or "").strip()
            if model_id and model_id.lower() not in ("default", "codex"):
                cmd.extend(["-m", model_id])
            proc_input = combined
        else:
            prompt_file = tmp_path / "prompt.txt"
            prompt_file.write_text(combined, encoding="utf-8")
            cmd = [
                exe,
                "--mode",
                "plan",
                "--disable-slash-commands",
                "--add-dir",
                str(tmp_path),
            ]
            model_id = (cfg.get("model") or "").strip()
            if model_id and model_id.lower() not in ("default", "agy", "antigravity"):
                cmd.extend(["-m", model_id])
            cmd.extend([
                "-p",
                "Read prompt.txt in the added directory and return ONLY the required valid JSON object. Do not modify any files.",
            ])
            proc_input = ""

        try:
            res = subprocess.run(
                cmd,
                input=proc_input,
                text=True,
                capture_output=True,
                encoding="utf-8",
                errors="replace",
                cwd=str(tmp_path),
                env=env,
                timeout=timeout,
                creationflags=creationflags,
            )
        except subprocess.TimeoutExpired:
            raise Problem(f"本机 CLI 响应超时（>{timeout}s），请检查网络代理或稍后重试") from None
        except Exception as e:
            raise Problem(f"启动本机 CLI 失败：{str(e)[:120]}") from None

        out_text = res.stdout or ""
        if auth_kind == "codex_cli":
            out_file = tmp_path / "out.txt"
            if out_file.exists():
                file_txt = out_file.read_text("utf-8", errors="replace").strip()
                if file_txt:
                    out_text = file_txt
        if res.returncode != 0 and not out_text.strip():
            err_msg = ANSI_RE.sub("", (res.stderr or res.stdout or "")).strip()
            err_line = next((ln.strip() for ln in err_msg.splitlines() if ln.strip()), "")
            raise Problem(f"本机 CLI 执行失败（code {res.returncode}）：{err_line[:180]}")

        obj = _extract_json_object(out_text)
        approx_tokens = max(1, (len(combined) + len(out_text)) // 4)
        return obj, {"total_tokens": approx_tokens}


class Problem(ValueError):
    pass


class Deferred(Problem):
    """A background job was paused before dispatch and should be requeued."""


def protect(value, decrypt=False):
    """Windows DPAPI, user scope. No plaintext fallback."""

    class Blob(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.c_void_p)]

    raw = base64.b64decode(value) if decrypt else value.encode()
    buffer = ctypes.create_string_buffer(raw)
    inp = Blob(len(raw), ctypes.addressof(buffer))
    out = Blob()
    api = ctypes.windll.crypt32
    fn = api.CryptUnprotectData if decrypt else api.CryptProtectData
    if not fn(ctypes.byref(inp), None, None, None, None, 1, ctypes.byref(out)):
        raise Problem("无法使用 Windows 用户凭据保护，请重新设置密钥")
    try:
        result = ctypes.string_at(out.data, out.size)
        return result.decode() if decrypt else base64.b64encode(result).decode()
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(out.data))


def address(raw):
    s = raw.strip().rstrip("/")
    u = urlsplit(s)
    if (
        not u.hostname
        or u.username is not None
        or u.password is not None
        or u.query
        or u.fragment
        or "\\" in s
        or re.search(r"\s", s)
        or (
            u.scheme != "https"
            and not (
                u.scheme == "http" and u.hostname in ["localhost", "127.0.0.1", "::1"]
            )
        )
    ):
        raise Problem("请填写 HTTPS 或本机 HTTP 地址，不含密钥、查询参数或片段")
    return s if s.endswith("/chat/completions") else s + "/chat/completions"


def key(cfg):
    if cfg["auth"] == "none" or cfg["auth"] in CLI_AUTHS:
        return ""
    if cfg["auth"] == "go":
        if cfg["endpoint"] != GO:
            raise Problem("本机 OpenCode Go 凭据仅限官方 Go 接口")
        try:
            k = (
                os.environ.get("OPENCODE_GO_API_KEY")
                or json.loads(AUTH_FILE.read_text("utf8"))["opencode-go"]["key"]
            )
            if k:
                return k
        except Exception:
            pass
        if _find_cli("opencode_cli"):
            raise Problem(
                "本机未找到 OpenCode Go 密钥文件；已检测到本机 OpenCode CLI，请在「AI 模型与系统设置」一键切换为「本机 OpenCode CLI（免填密钥）」"
            )
        raise Problem("本机未找到 OpenCode Go 凭据，请改用手动密钥")
    if not cfg["protected"]:
        raise Problem("请设置 API Key")
    return protect(cfg["protected"], True)


def settings(con):
    return dict(con.execute("select * from ai_settings").fetchone())


def public(con):
    cfg = settings(con)
    cfg["stored"] = bool(cfg.pop("protected"))
    cfg["used"] = con.execute(
        "select count(*) from ai_usage where created>=? and purpose in ('auto','batch')",
        (db.now()[:10],),
    ).fetchone()[0]
    cfg["available"] = available_backends()
    return cfg


def configure(b):
    auth = b["auth"]
    model = b["model"].strip()
    if not model or len(model) > 160 or auth not in ("go", "custom", "none", *CLI_AUTHS):
        raise Problem("模型或认证方式无效")
    if auth in CLI_AUTHS:
        url = f"https://cli.local/{auth}"
    else:
        url = address(b["endpoint"])
    if auth == "go" and url != GO:
        raise Problem("自定义地址请改用独立密钥或无密钥模式")
    daily, threshold = int(b["daily"]), int(b["threshold"])
    if not (1 <= daily <= 1000 and 1 <= threshold <= 100):
        raise Problem("请检查每日次数（1–1000）与高质量阈值（1–100）")
    with db.database() as con:
        old = settings(con)
        secret = ""
        if auth == "custom":
            if b.get("key", "").strip():
                secret = protect(b["key"].strip())
            elif old["endpoint"] == url and old["auth"] == "custom":
                secret = old["protected"]
            if not secret:
                raise Problem("地址变更时请重新输入 API Key，旧密钥不会转发")
        con.execute(
            "update ai_settings set endpoint=?,model=?,auth=?,protected=?,enabled=?,daily=?,threshold=?,revision=revision+1",
            (url, model, auth, secret, int(bool(b["enabled"])), daily, threshold),
        )
        return public(con)


def decode(response):
    if response.status_code != 200:
        code = response.status_code
        msg = {
            401: "密钥错误",
            403: "检查模型访问权限及工作区区域设置",
            404: "检查接口路径或模型名",
            402: "额度不足",
            429: "限流或额度用尽，请稍后重试",
            400: "接口不接受当前请求，请检查模型与参数",
        }.get(code, "模型服务异常")
        detail = ""
        try:
            raw_err = (response.text or "").strip()
            if raw_err:
                try:
                    j = json.loads(raw_err)
                    if isinstance(j, dict):
                        err_obj = j.get("error")
                        if isinstance(err_obj, dict):
                            detail = str(err_obj.get("message") or err_obj.get("code") or "")
                        elif isinstance(err_obj, str):
                            detail = err_obj
                        else:
                            detail = str(j.get("message") or j.get("detail") or "")
                except Exception:
                    detail = raw_err
            detail = re.sub(r"\s+", " ", detail).strip()[:140]
        except Exception:
            detail = ""
        if detail:
            raise Problem(f"HTTP {code} · {msg}（{detail}）")
        raise Problem(f"HTTP {code} · {msg}")
    if "event-stream" not in response.headers.get("content-type", "").lower():
        result = response.json()
        return result["choices"][0]["message"]["content"], result.get("usage") or {}
    chunks = []
    usage = {}
    completed = False
    start = time.monotonic()
    for line in response.iter_lines(chunk_size=256):
        if time.monotonic() - start > 200:
            raise Problem("模型响应超时")
        if not line.startswith(b"data:"):
            continue
        raw = line[5:].strip()
        if not raw:
            continue
        if raw == b"[DONE]":
            completed = True
            break
        try:
            obj = json.loads(raw)
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue
        if obj.get("error"):
            raise Problem("模型返回流式错误，请检查请求与额度")
        if obj.get("usage"):
            usage = obj["usage"]
        choices = obj.get("choices") or []
        if choices:
            choice = choices[0] or {}
            if choice.get("finish_reason") == "length":
                raise Problem("模型输出被截断，请重试")
            if choice.get("finish_reason") == "stop":
                completed = True
            delta = choice.get("delta") or {}
            if isinstance(delta, dict):
                chunks.append(delta.get("content") or "")
    if not completed and not "".join(chunks).strip():
        raise Problem("模型连接提前中断，请重试")
    return "".join(chunks), usage


def call(cfg, system, source, purpose, session):
    is_cli = cfg["auth"] in CLI_AUTHS
    if not is_cli:
        if address(cfg["endpoint"]) != cfg["endpoint"]:
            raise Problem("接口配置异常")
        headers = {"User-Agent": "ResearchPilot/0.5 (paper and source code analysis)"}
        secret = key(cfg)
        if secret:
            headers["Authorization"] = "Bearer " + secret
        body = dict(
            model=cfg["model"],
            stream=True,
            max_tokens=4200 if purpose != "test" else 300,
            messages=[
                dict(role="system", content=system),
                dict(role="user", content=source),
            ],
        )
        if urlsplit(cfg["endpoint"]).hostname == "opencode.ai":
            headers["x-opencode-session"] = str(
                uuid.uuid5(uuid.NAMESPACE_URL, "researchpilot/" + session)
            )
            body["response_format"] = {"type": "json_object"}
            if cfg["model"].startswith("deepseek-"):
                body["thinking"] = {"type": "disabled"}
    with db.database() as con:
        con.execute("begin immediate")
        current = public(con)
        if purpose == "batch":
            running = con.execute(
                """select 1 from batch_run r join batch_task t on t.batch_id=r.id
                where r.state='running' and t.state='working' and t.id=?""",
                (cfg["task_id"],),
            ).fetchone()
            if (
                not running
                or current["used"] >= current["daily"]
                or cfg["revision"] != current["revision"]
            ):
                raise Deferred("批量任务暂停，等待继续")
        if cfg["revision"] != current["revision"]:
            raise Problem("模型配置已变更，请重新确认")
        if purpose == "auto" and (
            not current["enabled"] or current["used"] >= current["daily"]
        ):
            raise Problem("自动总结已暂停或已达当天上限")
        attempt = con.execute(
            "insert into ai_usage(created,purpose,model,status) values(?,?,?,'running')",
            (db.now(), purpose, cfg["model"]),
        ).lastrowid
    status = "failed"
    tokens = None
    try:
        if is_cli:
            obj, usage = _call_cli(cfg, system, source, purpose)
            tokens = usage.get("total_tokens")
            status = "ok"
            return obj, {k: v for k, v in usage.items() if isinstance(v, int)}
        last_parse_err = None
        for retry_idx in range(2):
            req_body = body
            if retry_idx == 1:
                req_body = {
                    **body,
                    "messages": [
                        *body["messages"],
                        dict(
                            role="user",
                            content="请严格仅返回一个合法 JSON 对象，字符串内的双引号与反斜杠必须正确转义，不要输出任何额外说明。",
                        ),
                    ],
                }
            with requests.post(
                cfg["endpoint"],
                headers=headers,
                json=req_body,
                allow_redirects=False,
                stream=True,
                timeout=(12, 90),
            ) as r:
                if (
                    r.status_code == 400
                    and "response_format" in req_body
                    and retry_idx == 0
                ):
                    body.pop("response_format", None)
                    continue
                text, usage = decode(r)
            try:
                obj = _extract_json_object(text)
                tokens = usage.get("total_tokens")
                status = "ok"
                return obj, {k: v for k, v in usage.items() if isinstance(v, int)}
            except Problem as pe:
                last_parse_err = pe
                if retry_idx == 0 and purpose != "test":
                    continue
                raise
        raise last_parse_err or Problem("无法解析模型回复，请重试")
    except Problem:
        raise
    except requests.RequestException as e:
        raise Problem(
            f"网络连接失败（{type(e).__name__}），请检查地址、网络或代理"
        ) from None
    except Exception as e:
        raise Problem(
            f"无法解析模型回复（{type(e).__name__}: {str(e)[:80]}），请重试"
        ) from None
    finally:
        with db.database() as con:
            con.execute(
                "update ai_usage set status=?,tokens=? where id=?",
                (status, tokens, attempt),
            )
