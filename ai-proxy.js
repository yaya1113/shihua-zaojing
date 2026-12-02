#!/usr/bin/env node
/**
 * 拾花造境 · 本地 AI 生图代理
 * ------------------------------------------------------------------
 * 作用：让静态落地页（拾花造境-落地页.html）在浏览器里真正调用文生图模型，
 *       而不是在本地拼一张假图。
 *
 * 为什么需要它：
 *   - 页面是纯静态 HTML，凭据不能出现在前端源码里；
 *   - 上游生图接口需要 Bearer 凭据，必须由服务端持有；
 *   - 浏览器直连上游会有 CORS 限制，且 file:// 打开时 Origin 为 null。
 *
 * 依赖：无（仅用 Node 内置模块）。要求 Node.js >= 18。
 *
 * 用法：
 *   node ai-proxy.js          # 启动服务（默认 127.0.0.1:8787）
 *   node ai-proxy.js --session-only  # 交付模式：Key 只存内存，退出即清空
 *   PORT=9000 node ai-proxy.js --session-only
 *
 * 接口：
 *   GET  /setup         -> 一次性配置向导（浏览器粘贴 Key，写入 ai-key.json，热加载）
 *   POST /api/setup     -> { ok, provider, chatReady }  body: { provider, apiKey, model?, expiresAt?, chat? }
 *   GET  /api/health    -> { ok, provider, ready, chatReady, hint }
 *   POST /api/generate  -> { ok:true, url, model, provider, ms }
 *                         body: { prompt, size?, quality? }
 *   POST /api/chat      -> { ok:true, brief, model, ms }   （需 ai-key.json 的 chat 段）
 *                         body: { text, catalog, vibes, scenes }
 *
 *   POST /api/session  -> 真实调用模型测试连接，仅会话模式可用
 *   DELETE /api/session -> 清除内存 Key
 *
 * 凭据：默认读取同目录 ai-key.json；--session-only 模式不读写该文件。
 *   生图用 apiKey / provider；大模型需求理解用 chat: { baseUrl, model, apiKey }。
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { exec } = require('child_process');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = parseInt(process.env.PORT || '8787', 10);
const ROOT = __dirname;
const KEY_FILE = path.join(ROOT, 'ai-key.json');
const PAGE_FILE = path.join(ROOT, '拾花造境-落地页.html');
const SESSION_ONLY = process.env.SHIHUA_SESSION_ONLY === '1' || process.argv.includes('--session-only');
let sessionKey = null;

/* ---------------------------------------------------------------- 凭据 */

function loadKey() {
  if (SESSION_ONLY) return sessionKey;
  try {
    const raw = fs.readFileSync(KEY_FILE, 'utf8');
    const k = JSON.parse(raw);
    if (!k || !k.apiKey) return null;
    if (k.expiresAt && new Date(k.expiresAt).getTime() < Date.now()) {
      return { ...k, __expired: true };
    }
    return k;
  } catch (e) {
    return null;
  }
}

function setupUrl() {
  return 'http://' + HOST + ':' + PORT + '/setup';
}

function keyState() {
  const k = loadKey();
  if (!k) {
    return {
      ready: false,
      provider: null,
      sessionOnly: SESSION_ONLY,
      hint: SESSION_ONLY
        ? '请在页面填写本次运行的 API Key，并先测试连接'
        : '未配置生图凭据 · 打开 ' + setupUrl() + ' 一次性配置（免费 Key 即可）'
    };
  }
  if (k.__expired) {
    return {
      ready: false,
      provider: k.provider || null,
      sessionOnly: SESSION_ONLY,
      hint: '凭据已于 ' + k.expiresAt + ' 过期 · ' + (SESSION_ONLY ? '请清除后重新填写' : '打开 ' + setupUrl() + ' 换成长期有效的免费 Key')
    };
  }
  return { ready: true, provider: k.provider || 'siliconflow', sessionOnly: SESSION_ONLY, hint: SESSION_ONLY ? '本次运行凭据已就绪' : '凭据就绪' };
}

/* ------------------------------------------------------------ HTTP 工具 */

function postJSON(target, headers, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(target);
    const payload = JSON.stringify(body);
    const req = https.request(
      {
        host: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method: 'POST',
        headers: Object.assign({}, headers, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        })
      },
      (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(d) });
          } catch (e) {
            reject(new Error('上游返回非 JSON（HTTP ' + res.statusCode + '）：' + d.slice(0, 180)));
          }
        });
      }
    );
    req.setTimeout(timeoutMs || 60000, () => req.destroy(new Error('上游请求超时')));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/* ------------------------------------------------------------- 各家上游 */

/* WorkBuddy 内置的多模态生图服务（免用户密钥，Bearer 为会话临时凭据） */
async function genMiora(key, prompt, size, quality) {
  const base = 'https://public.miora.qq.com/api/ai/workbuddy-proxy';
  const headers = { Authorization: 'Bearer ' + key.apiKey };
  const body = { prompt };
  if (size) body.size = size;
  if (quality) body.quality = quality;

  const res = await postJSON(base + '/image/generate/submit', headers, body, 90000);
  const data = res.body && res.body.data;
  if (res.status !== 200 || !data) {
    const msg = (res.body && (res.body.message || res.body.code)) || ('HTTP ' + res.status);
    throw new Error('上游生图服务返回错误：' + msg);
  }
  if (data.mode === 'sync') {
    const file = (data.resultFiles || [])[0];
    if (!file) throw new Error('上游未返回图片文件（status=' + (data.status || '?') + '）');
    return { url: file.signedUrl, model: data.model || 'unknown', taskId: data.upstreamTaskId };
  }
  /* 异步模式：轮询直到终态 */
  const taskId = data.upstreamTaskId;
  if (!taskId) throw new Error('上游未返回任务 ID');
  const deadline = Date.now() + 120000;
  let interval = 2500;
  while (Date.now() < deadline) {
    await sleep(interval);
    interval = Math.min(Math.round(interval * 1.4), 8000);
    const q = await postJSON(base + '/image/query-task', headers, { upstreamTaskIds: [taskId] }, 30000);
    const entry = q.body && q.body.data && q.body.data[taskId];
    if (!entry) continue;
    if (entry.status === 'completed') {
      const file = (entry.resultFiles || [])[0];
      if (!file) throw new Error('任务完成但没有图片文件');
      return { url: file.signedUrl, model: data.model || 'unknown', taskId };
    }
    if (entry.status === 'failed' || entry.status === 'cancelled') {
      throw new Error('生图任务失败：' + (entry.errorMessage || entry.status));
    }
  }
  throw new Error('生图任务超时（120s）');
}

/* 阿里云百炼 · 通义万相（同步模式） */
async function genDashscope(key, prompt, size) {
  const res = await postJSON(
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis',
    { Authorization: 'Bearer ' + key.apiKey, 'X-DashScope-Async': 'disable' },
    { model: key.model || 'wanx-v1', prompt, size: size || '1024x1024', n: 1 },
    90000
  );
  const url = res.body && res.body.output && res.body.output.results && res.body.output.results[0] && res.body.output.results[0].url;
  if (!url) throw new Error('通义万相返回错误：' + JSON.stringify(res.body).slice(0, 200));
  return { url, model: key.model || 'wanx-v1' };
}

/* SiliconFlow（OpenAI 兼容） */
async function genSiliconflow(key, prompt, size) {
  const res = await postJSON(
    'https://api.siliconflow.cn/v1/images/generations',
    { Authorization: 'Bearer ' + key.apiKey },
    { model: key.model || 'Kwai-Kolors/Kolors', prompt, image_size: size || '1024x1024', n: 1 },
    90000
  );
  const url = res.body && res.body.data && res.body.data[0] && res.body.data[0].url;
  if (!url) throw new Error('SiliconFlow 返回错误：' + JSON.stringify(res.body).slice(0, 200));
  return { url, model: key.model || 'Kwai-Kolors/Kolors' };
}

/* ------------------------------------------------------- 大模型：需求理解 */
/* 只在 ai-key.json 配了 chat 段时启用，走 OpenAI 兼容 /chat/completions。
   它只负责「读懂顾客那句话」；花材库、支数与价格仍由页面本地引擎实算。 */
function chatConfig(key) {
  const c = (key && key.chat) || null;
  if (!c || !c.apiKey) return null;
  return {
    baseUrl: String(c.baseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, ''),
    model: c.model || 'qwen-plus',
    apiKey: c.apiKey
  };
}

async function chatLLM(key, payload) {
  const cfg = chatConfig(key);
  if (!cfg) throw new Error('未配置大模型（ai-key.json 缺少 chat 段）');
  const sys =
    '你是花店的需求解析器。只输出一个 JSON 对象，不要解释、不要代码围栏。' +
    '字段：budget(数字或 null，人民币总价上限)、include(数组，顾客想要的花材 id)、exclude(数组，顾客不要的花材 id)、' +
    'hues(数组，取值 pink/white/yellow/blue/purple/champagne/green/red/orange)、vibes(数组，取值来自入参 vibes)、' +
    'scene(字符串或 null，取值来自入参 scenes 的 id)。' +
    '花材 id 只能从入参 catalog 里选，库里没有的一律不要写。无法判断的字段给 null 或空数组，不要编造数字。';
  const res = await postJSON(
    cfg.baseUrl + '/chat/completions',
    { Authorization: 'Bearer ' + cfg.apiKey },
    {
      model: cfg.model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: JSON.stringify(payload) }
      ]
    },
    25000
  );
  const content = res.body && res.body.choices && res.body.choices[0] &&
    res.body.choices[0].message && res.body.choices[0].message.content;
  if (res.status !== 200 || !content) {
    const msg = (res.body && (res.body.message || res.body.code ||
      (res.body.error && res.body.error.message))) || ('HTTP ' + res.status);
    throw new Error('大模型返回错误：' + msg);
  }
  return { content: content, model: cfg.model };
}

function extractJSON(s) {
  let t = String(s).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('大模型没有返回 JSON 对象');
  return JSON.parse(t.slice(a, b + 1));
}

/* 把生成结果落盘缓存：签名 URL 24 小时后失效，本地缓存可长期复用 */
const CACHE_DIR = path.join(ROOT, 'assets', 'generated');

function cacheName(taskId, model) {
  const safe = String(model || 'img').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 28);
  const uid = String(taskId || Date.now()).replace(/[^a-zA-Z0-9]/g, '').slice(-12) || String(Date.now());
  return safe + '-' + uid + '.png';
}

function downloadTo(url, dest, attempt) {
  attempt = attempt || 0;
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 45000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        downloadTo(res.headers.location, dest, attempt).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('下载生成图失败 HTTP ' + res.statusCode));
        return;
      }
      fs.mkdir(path.dirname(dest), { recursive: true }, (mkErr) => {
        if (mkErr) return reject(mkErr);
        const out = fs.createWriteStream(dest);
        res.pipe(out);
        /* 必须等 close（fd 已关闭、文件落盘完成）再返回，
           否则浏览器可能在文件写完前发起请求，拿到截断的响应。 */
        out.on('close', () => {
          try {
            const st = fs.statSync(dest);
            if (st.size < 1024) {
              reject(new Error('下载得到的图片不完整（' + st.size + ' 字节）'));
              return;
            }
            resolve(dest);
          } catch (e) {
            reject(e);
          }
        });
        out.on('error', reject);
      });
    });
    req.on('timeout', () => req.destroy(new Error('下载生成图超时')));
    req.on('error', (e) => {
      /* COS 偶发连接重置，最多重试 2 次 */
      if (attempt < 2) {
        setTimeout(() => downloadTo(url, dest, attempt + 1).then(resolve, reject), 600);
      } else {
        reject(e);
      }
    });
  });
}

async function cacheImage(url, model, taskId) {
  try {
    const name = cacheName(taskId, model);
    const dest = path.join(CACHE_DIR, name);
    if (!fs.existsSync(dest)) await downloadTo(url, dest);
    return 'assets/generated/' + name;
  } catch (e) {
    console.warn('[ai-proxy] 图片落盘失败（不影响使用远程链接）：' + e.message);
    return null;
  }
}

async function generate(prompt, size, quality) {
  const key = loadKey();
  if (!key) throw new Error(SESSION_ONLY ? '尚未连接，请在页面填写本次运行 API Key 并测试连接' : '未配置生图凭据（ai-key.json 不存在或缺少 apiKey）');
  if (key.__expired) throw new Error('生图凭据已过期（' + key.expiresAt + '），请更新 ai-key.json');

  const provider = (key.provider || 'miora').toLowerCase();
  const t0 = Date.now();
  let out;
  if (provider === 'miora') out = await genMiora(key, prompt, size, quality);
  else if (provider === 'dashscope') out = await genDashscope(key, prompt, size);
  else if (provider === 'siliconflow') out = await genSiliconflow(key, prompt, size);
  else throw new Error('不支持的 provider：' + provider + '（可选 miora / dashscope / siliconflow）');

  return { url: out.url, model: out.model, provider, ms: Date.now() - t0, taskId: out.taskId };
}

/* ------------------------------------------------------- 一次性配置向导 */
/* GET /setup：浏览器里粘贴一次 Key 即可，写入本机 ai-key.json，热加载无需重启。
   POST /api/setup：只接受回环请求（服务本身只监听 127.0.0.1），密钥不落日志。 */

function setupHTML() {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>拾花造境 · AI 生图一次性配置</title>
<style>
  :root{--ink:#2b2620;--cream:#faf6ef;--line:#e5dccd;--accent:#a8763e;--ok:#3e7a4e;--bad:#b04a3a}
  *{box-sizing:border-box}body{margin:0;background:var(--cream);color:var(--ink);
    font:15px/1.7 "Noto Serif SC","Songti SC",serif;padding:32px 16px}
  .wrap{max-width:680px;margin:0 auto}
  h1{font-size:24px;margin:0 0 4px}h2{font-size:16px;margin:26px 0 8px}
  .sub{color:#7a6f5f;font-size:13px;margin-bottom:20px}
  .card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin:12px 0}
  .st{font-size:13px;padding:10px 14px;border-radius:8px;background:#f3ede2;margin-bottom:14px}
  .st.ok{background:#e8f2e9;color:var(--ok)}.st.bad{background:#f7e9e5;color:var(--bad)}
  label.pv{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid var(--line);
    border-radius:10px;margin:8px 0;cursor:pointer;background:#fff}
  label.pv input{margin-top:5px}label.pv b{font-size:14px}label.pv small{display:block;color:#7a6f5f;font-size:12px}
  label.pv.sel{border-color:var(--accent);background:#fdf9f1}
  .tag{font-size:11px;border:1px solid var(--ok);color:var(--ok);border-radius:4px;padding:0 5px;margin-left:6px}
  input[type=text],input[type=password],input[type=datetime-local]{width:100%;padding:9px 12px;border:1px solid var(--line);
    border-radius:8px;font:14px/1.5 monospace;background:#fffdf9;color:var(--ink)}
  .row{margin:10px 0}.row small{color:#7a6f5f;font-size:12px;display:block;margin-top:3px}
  button{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:11px 26px;font-size:15px;cursor:pointer}
  button:disabled{opacity:.5;cursor:wait}
  .msg{margin-top:12px;font-size:14px;padding:10px 14px;border-radius:8px;display:none}
  .msg.ok{display:block;background:#e8f2e9;color:var(--ok)}.msg.bad{display:block;background:#f7e9e5;color:var(--bad)}
  a{color:var(--accent)}details{margin:10px 0;font-size:13px}summary{cursor:pointer;color:var(--accent)}
  ol{padding-left:20px;margin:8px 0}code{background:#f3ede2;padding:1px 5px;border-radius:4px;font-size:12px}
  .note{font-size:12px;color:#7a6f5f;margin-top:18px;border-top:1px dashed var(--line);padding-top:12px}
</style></head><body><div class="wrap">
<h1>拾花造境 · AI 生图一次性配置</h1>
<div class="sub">配好这一次，以后双击「启动AI生图.bat」就能直接真实出图，不用再管凭据。</div>
<div class="st" id="st">正在检测当前凭据…</div>

<div class="card">
<h2 style="margin-top:0">第 1 步 · 选一个生图服务</h2>
<label class="pv sel"><input type="radio" name="pv" value="siliconflow" checked>
  <span><b>SiliconFlow 硅基流动</b><span class="tag">推荐 · Kolors 免费</span>
  <small>手机号注册即可拿 Key，Kwai-Kolors/Kolors 模型免费、长期有效，国内直连。</small></span></label>
<label class="pv"><input type="radio" name="pv" value="dashscope">
  <span><b>阿里云百炼 · 通义万相</b>
  <small>支付宝/淘宝账号可登录，新用户有免费额度，Key 长期有效。</small></span></label>
<label class="pv"><input type="radio" name="pv" value="miora">
  <span><b>WorkBuddy 内置通道（临时演示）</b>
  <small>免注册，但凭据约 15 分钟过期，只适合当场演示，不适合交作业后反复打开。</small></span></label>

<h2>第 2 步 · 粘贴 API Key</h2>
<div class="row"><input type="text" id="key" placeholder="sk-xxxxxxxxxxxxxxxx" autocomplete="off" spellcheck="false">
  <small id="keyHint">在下方「怎么免费拿 Key」里按步骤复制过来即可。密钥只写入本机 ai-key.json。</small></div>
<div class="row"><input type="text" id="model" placeholder="模型名（可留空，默认 Kwai-Kolors/Kolors）">
  <small>一般不用填。</small></div>
<div class="row" id="expRow" style="display:none"><input type="datetime-local" id="exp">
  <small>miora 临时凭据的到期时刻（默认 15 分钟后）。</small></div>
<div class="row"><label style="font-size:13px;cursor:pointer">
  <input type="checkbox" id="chat"> 同时启用「大模型读懂备注」（可选，用同一个 Key，仍免费）</label></div>
<button id="save">保存并启用</button>
<div class="msg" id="msg"></div>
</div>

<div class="card">
<details open><summary><b>怎么免费拿 Key（约 3 分钟，以 SiliconFlow 为例）</b></summary>
<ol>
  <li>打开 <a href="https://cloud.siliconflow.cn" target="_blank" rel="noopener">cloud.siliconflow.cn</a>，手机号注册/登录；</li>
  <li>左侧「API 密钥」→「新建 API 密钥」，复制以 <code>sk-</code> 开头的那串；</li>
  <li>粘贴到上面第 2 步，点「保存并启用」，完成。Kolors 模型免费，无需充值。</li>
</ol>
选阿里云百炼的话：打开 <a href="https://bailian.console.aliyun.com" target="_blank" rel="noopener">bailian.console.aliyun.com</a> → 右上角「API-KEY」→ 创建，同样粘贴即可。</details>
<details><summary><b>为什么不能零配置直接出图？</b></summary>
真实图像模型都要凭据，这是行业现状。2026-11-25 实测过免密钥公共通道：免费额度已收费化（返回 402）或限流（503），不可用；
内置 miora 通道免注册但 15 分钟过期。所以这里用「一次配置、长期有效」的免费 Key 方案，配完就不再折腾。</details>
</div>

<div class="note">安全说明：本服务只监听 127.0.0.1（本机），密钥不会进入网页前端源码、不会上传到任何第三方页面，
ai-key.json 已被 .gitignore 排除、不会进仓库。生成图按法规保留「AI生成」标识。</div>
</div>
<script>
var $=function(s){return document.querySelector(s)};
var DEF={siliconflow:{model:'Kwai-Kolors/Kolors',ph:'sk-xxxxxxxxxxxxxxxx'},
         dashscope:{model:'wanx-v1',ph:'sk-xxxxxxxxxxxxxxxx'},
         miora:{model:'',ph:'ck_t_ 开头的临时凭据'}};
function pv(){return document.querySelector('input[name=pv]:checked').value}
function syncPV(){
  document.querySelectorAll('label.pv').forEach(function(l){l.classList.toggle('sel',l.querySelector('input').checked)});
  var p=pv();$('#model').placeholder='模型名（可留空，默认 '+(DEF[p].model||'上游默认')+'）';
  $('#key').placeholder=DEF[p].ph;$('#expRow').style.display=p==='miora'?'':'none';
  $('#chat').disabled=p==='miora';if(p==='miora')$('#chat').checked=false;
}
document.querySelectorAll('input[name=pv]').forEach(function(r){r.addEventListener('change',syncPV)});
fetch('/api/health').then(function(r){return r.json()}).then(function(j){
  var el=$('#st');
  if(j.ready){el.className='st ok';el.textContent='当前凭据已就绪（'+j.provider+'）。保存新 Key 会覆盖旧配置。';}
  else{el.className='st bad';el.textContent='当前不可用：'+(j.hint||'未配置');}
}).catch(function(){$('#st').className='st bad';$('#st').textContent='无法连接代理';});
$('#save').addEventListener('click',function(){
  var p=pv(),key=$('#key').value.trim(),msg=$('#msg');
  msg.className='msg';
  if(key.length<8){msg.className='msg bad';msg.textContent='Key 看起来太短了，请完整复制（通常以 sk- 开头）。';return;}
  var body={provider:p,apiKey:key,model:$('#model').value.trim()||undefined,chat:{enabled:$('#chat').checked}};
  if(p==='miora'){var e=$('#exp').value;body.expiresAt=e?new Date(e).toISOString():new Date(Date.now()+15*60000).toISOString();}
  $('#save').disabled=true;
  fetch('/api/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    .then(function(r){return r.json()})
    .then(function(j){
      $('#save').disabled=false;
      if(j.ok){msg.className='msg ok';
        msg.innerHTML='配置成功，真实生图已启用。<a href="/">→ 打开落地页，点「生成搭配方案」试试</a>';}
      else{msg.className='msg bad';msg.textContent=j.error||'保存失败';}
    })
    .catch(function(e){$('#save').disabled=false;msg.className='msg bad';msg.textContent='请求失败：'+e.message;});
});
syncPV();
</script></body></html>`;
}

function normalizeCredential(payload) {
  const providers = ['siliconflow', 'dashscope', 'miora'];
  const provider = String(payload.provider || '').toLowerCase();
  if (providers.indexOf(provider) < 0) throw new Error('provider 只能是 siliconflow / dashscope / miora');
  const apiKey = String(payload.apiKey || '').trim();
  if (apiKey.length < 8 || apiKey.length > 256) throw new Error('apiKey 长度不合法（8–256 字符）');
  const model = payload.model ? String(payload.model).trim().slice(0, 60) : undefined;
  const cfg = { provider, apiKey };
  if (model) cfg.model = model;

  if (provider === 'miora') {
    const exp = payload.expiresAt ? new Date(payload.expiresAt) : new Date(Date.now() + 15 * 60000);
    if (isNaN(exp.getTime())) throw new Error('expiresAt 不是合法时间');
    if (exp.getTime() < Date.now()) throw new Error('expiresAt 已是过去时间，临时凭据请填未来时刻');
    cfg.expiresAt = exp.toISOString();
  }

  if (payload.chat && payload.chat.enabled && provider !== 'miora') {
    const def = provider === 'dashscope'
      ? { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' }
      : { baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' };
    const baseUrl = String(payload.chat.baseUrl || def.baseUrl);
    if (!/^https:\/\/[^\s]{1,190}$/.test(baseUrl)) throw new Error('chat.baseUrl 必须是 https 地址');
    cfg.chat = {
      baseUrl: baseUrl,
      model: String(payload.chat.model || def.model).slice(0, 80),
      apiKey: String(payload.chat.apiKey || apiKey).trim()
    };
  }
  return cfg;
}

function handleSetup(payload) {
  const cfg = normalizeCredential(payload);
  const tmp = KEY_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, KEY_FILE);
  console.log('[ai-proxy] 凭据已更新 provider=' + cfg.provider + ' chat=' + (cfg.chat ? 'on' : 'off') + '（密钥不打印）');
  return { ok: true, provider: cfg.provider, chatReady: !!cfg.chat };
}

async function testSessionCredential(payload) {
  const cfg = normalizeCredential(payload);
  sessionKey = null;
  if (cfg.provider === 'miora') throw new Error('交付模式请使用 SiliconFlow 长期 Key');
  if (!cfg.chat) {
    const def = cfg.provider === 'dashscope'
      ? { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' }
      : { baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' };
    cfg.chat = { baseUrl: def.baseUrl, model: def.model, apiKey: cfg.apiKey };
  }
  cfg.chat.apiKey = cfg.apiKey;
  const t0 = Date.now();
  const out = await chatLLM(cfg, {
    text: '连接测试：请只返回 JSON 对象 {"ok":true}',
    catalog: [], vibes: [], scenes: []
  });
  const brief = extractJSON(out.content);
  if (!brief || brief.ok !== true) throw new Error('模型已响应，但返回内容不符合连接测试预期');
  sessionKey = cfg;
  return { ok: true, provider: cfg.provider, model: out.model, ms: Date.now() - t0 };
}

/* ------------------------------------------------------------- 静态资源 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/拾花造境-落地页.html';
  const abs = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!abs.startsWith(ROOT)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(abs, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found: ' + rel);
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(buf);
  });
}

/* ----------------------------------------------------------------- 服务 */

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '*';
  const base = {
    'Access-Control-Allow-Origin': origin === 'null' ? '*' : origin,
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600'
  };

  if (req.method === 'OPTIONS') {
    res.writeHead(204, base).end();
    return;
  }

  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/setup' && req.method === 'GET') {
    if (SESSION_ONLY) {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }
    res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8' }, base));
    res.end(setupHTML());
    return;
  }

  if (urlPath === '/api/setup' && req.method === 'POST') {
    if (SESSION_ONLY) {
      res.writeHead(403, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
      res.end(JSON.stringify({ ok: false, error: '交付模式不保存密钥，请在页面使用本次运行 API Key' }));
      return;
    }
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      const hdr = Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base);
      let payload = {};
      try {
        payload = JSON.parse(raw || '{}');
      } catch (e) {
        res.writeHead(400, hdr).end(JSON.stringify({ ok: false, error: '请求体不是合法 JSON' }));
        return;
      }
      try {
        const out = handleSetup(payload);
        res.writeHead(200, hdr).end(JSON.stringify(out));
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        console.error('[ai-proxy] 配置失败：' + msg);
        res.writeHead(400, hdr).end(JSON.stringify({ ok: false, error: msg }));
      }
    });
    return;
  }

  if (urlPath === '/api/session' && req.method === 'POST') {
    if (!SESSION_ONLY) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: '当前不是会话密钥模式' }));
      return;
    }
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', async () => {
      const hdr = Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base);
      let payload = {};
      try {
        payload = JSON.parse(raw || '{}');
      } catch (e) {
        res.writeHead(400, hdr).end(JSON.stringify({ ok: false, error: '请求体不是合法 JSON' }));
        return;
      }
      try {
        const out = await testSessionCredential(payload);
        res.writeHead(200, hdr).end(JSON.stringify(out));
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        res.writeHead(502, hdr).end(JSON.stringify({ ok: false, error: msg }));
      }
    });
    return;
  }

  if (urlPath === '/api/session' && req.method === 'DELETE') {
    sessionKey = null;
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (urlPath === '/api/health') {
    const st = keyState();
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
    res.end(JSON.stringify(Object.assign({ ok: true, chatReady: !!chatConfig(loadKey()) }, st)));
    return;
  }

  if (urlPath === '/api/chat' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', async () => {
      const t0 = Date.now();
      let payload = {};
      try {
        payload = JSON.parse(raw || '{}');
      } catch (e) {
        res.writeHead(400, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
        res.end(JSON.stringify({ ok: false, error: '请求体不是合法 JSON' }));
        return;
      }
      const text = String(payload.text || '').trim();
      if (!text) {
        res.writeHead(400, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
        res.end(JSON.stringify({ ok: false, error: 'text 不能为空' }));
        return;
      }
      try {
        const key = loadKey();
        if (!key) throw new Error(SESSION_ONLY ? '尚未连接，请在页面填写本次运行 API Key 并测试连接' : '未配置生图凭据（ai-key.json 不存在或缺少 apiKey）');
        if (key.__expired) throw new Error('凭据已过期（' + key.expiresAt + '），请重新填写');
        const out = await chatLLM(key, {
          text: text,
          catalog: payload.catalog || [],
          vibes: payload.vibes || [],
          scenes: payload.scenes || []
        });
        const brief = extractJSON(out.content);
        console.log('[ai-proxy] 需求理解完成 ' + out.model + ' ' + (Date.now() - t0) + 'ms');
        res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
        res.end(JSON.stringify({ ok: true, brief: brief, model: out.model, ms: Date.now() - t0 }));
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        console.error('[ai-proxy] 需求理解失败：' + msg);
        res.writeHead(502, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
        res.end(JSON.stringify({ ok: false, error: msg, totalMs: Date.now() - t0 }));
      }
    });
    return;
  }

  if (urlPath === '/api/generate' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', async () => {
      const t0 = Date.now();
      let payload = {};
      try {
        payload = JSON.parse(raw || '{}');
      } catch (e) {
        res.writeHead(400, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
        res.end(JSON.stringify({ ok: false, error: '请求体不是合法 JSON' }));
        return;
      }
      const prompt = String(payload.prompt || '').trim();
      if (!prompt) {
        res.writeHead(400, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
        res.end(JSON.stringify({ ok: false, error: 'prompt 不能为空' }));
        return;
      }
      try {
        const out = await generate(prompt, payload.size || '1024x1024', payload.quality || '');
        const localPath = await cacheImage(out.url, out.model, out.taskId);
        console.log('[ai-proxy] 生图完成 ' + out.provider + '/' + out.model + ' ' + out.ms + 'ms' + (localPath ? ' -> ' + localPath : ''));
        res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
        res.end(JSON.stringify({
          ok: true,
          url: localPath || out.url,
          remoteUrl: out.url,
          localPath: localPath,
          model: out.model,
          provider: out.provider,
          ms: out.ms
        }));
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        console.error('[ai-proxy] 生图失败：' + msg);
        res.writeHead(502, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, base));
        res.end(JSON.stringify({ ok: false, error: msg, totalMs: Date.now() - t0 }));
      }
    });
    return;
  }

  serveStatic(req, res, urlPath);
});

server.listen(PORT, HOST, () => {
  const st = keyState();
  console.log('');
  console.log('  拾花造境 · AI 生图代理已启动');
  console.log('  ------------------------------------------------');
  console.log('  地址    http://' + HOST + ':' + PORT + '/');
  console.log('  凭据    ' + (st.ready ? st.provider + ' · 已就绪' : '未就绪 · ' + st.hint));
  console.log('  用法    浏览器会自动打开' + (SESSION_ONLY ? '落地页（在页面填写本次运行 Key）' : (st.ready ? '落地页' : '一次性配置向导')) + '；本窗口保持开着');
  console.log('  停止    Ctrl + C');
  console.log('');
  if (!process.env.NO_OPEN) {
    const url = 'http://' + HOST + ':' + PORT + (SESSION_ONLY || st.ready ? '/' : '/setup');
    const cmd = process.platform === 'win32' ? 'cmd /c start "" "' + url + '"'
      : process.platform === 'darwin' ? 'open "' + url + '"'
      : 'xdg-open "' + url + '"';
    exec(cmd, () => {});
  }
});

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error('[ai-proxy] 端口 ' + PORT + ' 已被占用。可能代理已经在运行了，直接访问 http://' + HOST + ':' + PORT + '/ 试试。');
  } else {
    console.error('[ai-proxy] 启动失败：' + (e && e.message));
  }
  process.exit(1);
});
