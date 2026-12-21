#!/usr/bin/env node
// Minimal OpenAI-compatible mock used only for the isolated astra-mode E2E.
// It plays a goal-driven model: get_goal -> update_goal(complete) -> retry if
// the verify gate denies the first completion -> final assistant text.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const port = Number(process.env.ASTRA_MOCK_PORT ?? 62801)
const logDir = path.resolve(process.argv[2] ?? '.e2e-mock')
fs.mkdirSync(logDir, { recursive: true })
const logFile = path.join(logDir, 'requests.jsonl')
let counter = 0
let lastGoal = null

function flattenContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(part => typeof part === 'string' ? part : (part?.text ?? part?.content ?? JSON.stringify(part))).join('\n')
  }
  return JSON.stringify(content ?? '')
}

function lastToolResult(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role !== 'tool') continue
    let name = m.name
    if (!name && m.tool_call_id) {
      for (let j = i - 1; j >= 0; j--) {
        const calls = messages[j]?.tool_calls ?? []
        const hit = calls.find(c => c.id === m.tool_call_id)
        if (hit) { name = hit.function?.name; break }
      }
    }
    return { name, content: flattenContent(m.content) }
  }
  return null
}

function parseGoal(text) {
  try {
    const parsed = JSON.parse(text)
    const goal = parsed?.goal ?? parsed?.data?.goal ?? parsed
    if (goal?.id && typeof goal.revision === 'number') return goal
  } catch { /* not JSON; inspect the text form */ }
  const id = /"id"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? /\bid\s*:\s*([A-Za-z0-9_.:-]+)/.exec(text)?.[1]
  const rev = /"revision"\s*:\s*(\d+)/.exec(text)?.[1] ?? /\brevision\s*:\s*(\d+)/.exec(text)?.[1]
  if (id && rev !== undefined) return { id, revision: Number(rev) }
  return null
}

function decide(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const lastMessage = messages[messages.length - 1]
  if (lastMessage?.role === 'user') {
    return { kind: 'tool', name: 'get_goal', args: {}, why: 'new turn/round; read current goal state first' }
  }
  const last = lastToolResult(messages)
  if (!last) {
    return { kind: 'tool', name: 'get_goal', args: {}, why: 'no tool result yet; inspect the goal' }
  }
  if (last.name === 'get_goal' || last.name === 'create_goal') {
    const goal = parseGoal(last.content)
    if (!goal) return { kind: 'text', text: 'MOCK: could not parse goal: ' + last.content.slice(0, 300), why: 'unparseable get_goal' }
    lastGoal = goal
    return { kind: 'tool', name: 'update_goal', args: { goal_id: goal.id, revision: goal.revision, action: 'complete' }, why: 'ask to complete goal ' + goal.id }
  }
  if (last.name === 'update_goal') {
    if (/ASTRA_VERIFY_FAILED|验收未通过|执行验收|verify denied|验证命令/i.test(last.content)) {
      return { kind: 'tool', name: 'get_goal', args: {}, why: 'verify denied; re-read goal and retry completion' }
    }
    return { kind: 'text', text: '验收通过，任务完成。', why: 'update_goal result accepted' }
  }
  return { kind: 'text', text: 'MOCK: unexpected tool result from ' + String(last.name), why: 'fallback' }
}

function sse(res, id, model, deltas, finishReason, usage) {
  const send = obj => res.write('data: ' + JSON.stringify(obj) + '\n\n')
  const base = { id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  })
  for (const delta of deltas) {
    send({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })
  if (usage) send({ ...base, choices: [], usage })
  res.write('data: [DONE]\n\n')
  res.end()
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (req.method === 'GET' && url.pathname.endsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model', owned_by: 'astra-e2e' }] }))
    return
  }
  if (req.method !== 'POST' || !url.pathname.endsWith('/chat/completions')) {
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'not found' } }))
    return
  }
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    let body
    try { body = JSON.parse(raw) } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'invalid json' } }))
      return
    }
    counter += 1
    const decision = decide(body)
    const id = 'chatcmpl-mock-' + counter
    fs.appendFileSync(logFile, JSON.stringify({
      n: counter,
      at: new Date().toISOString(),
      url: req.url,
      model: body.model,
      stream: body.stream,
      toolNames: (body.tools ?? []).map(t => t.function?.name),
      lastMessages: (body.messages ?? []).slice(-4).map(m => ({ role: m.role, name: m.name, tool_call_id: m.tool_call_id, content: flattenContent(m.content).slice(0, 1200), tool_calls: m.tool_calls })),
      decision,
    }) + '\n')
    const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
    const model = body.model ?? 'mock-model'
    if (decision.kind === 'tool') {
      sse(res, id, model, [
        { role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_mock_' + counter, type: 'function', function: { name: decision.name, arguments: JSON.stringify(decision.args) } }] },
      ], 'tool_calls', usage)
    } else {
      sse(res, id, model, [
        { role: 'assistant', content: decision.text },
      ], 'stop', usage)
    }
  })
})
server.listen(port, '127.0.0.1', () => {
  fs.writeFileSync(path.join(logDir, 'ready.txt'), String(server.address().port))
  console.log('mock llm listening on http://127.0.0.1:' + port)
})
