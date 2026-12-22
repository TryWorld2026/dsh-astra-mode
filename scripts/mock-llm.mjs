#!/usr/bin/env node
// Minimal OpenAI-compatible mock used only for the isolated astra-mode E2E.
// It plays a goal-driven model: get_goal -> update_goal(complete) -> retry if
// the verify gate denies the first completion -> final assistant text.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const port = Number(process.env.ASTRA_MOCK_PORT ?? 62801)
const logDir = path.resolve(process.argv[2] ?? '.e2e-mock')
const scenarioFile = process.env.ASTRA_MOCK_SCENARIO ? path.resolve(process.env.ASTRA_MOCK_SCENARIO) : null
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

/** Scripted steps from ASTRA_MOCK_SCENARIO; null keeps the default goal-playing mock. */
function loadScenario() {
  if (!scenarioFile) return null
  try {
    const data = JSON.parse(fs.readFileSync(scenarioFile, 'utf8'))
    return Array.isArray(data?.steps) ? data.steps : null
  } catch {
    return null
  }
}

function toolNameOf(messages, index) {
  const m = messages[index]
  let name = m?.name
  if (!name && m?.tool_call_id) {
    for (let j = index - 1; j >= 0; j--) {
      const hit = (messages[j]?.tool_calls ?? []).find(c => c.id === m.tool_call_id)
      if (hit) { name = hit.function?.name; break }
    }
  }
  return name
}

function latestGoalFromMessages(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role !== 'tool') continue
    const name = toolNameOf(messages, i)
    if (name !== 'get_goal' && name !== 'create_goal') continue
    const goal = parseGoal(flattenContent(messages[i].content))
    if (goal) return goal
  }
  return null
}

/** Replace {"$goal": true} in any object with goal_id and revision from the latest parsed goal. */
function expandGoalArgs(value, goal) {
  if (Array.isArray(value)) return value.map(item => expandGoalArgs(item, goal))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (key === '$goal' && item === true) {
        if (goal) {
          out.goal_id = goal.id
          out.revision = goal.revision
        }
        continue
      }
      out[key] = expandGoalArgs(item, goal)
    }
    return out
  }
  return value
}

function decideScenario(body) {
  const steps = loadScenario()
  if (!steps) return null
  const messages = Array.isArray(body.messages) ? body.messages : []
  // One assistant message is appended per round-trip, so its count is the step cursor.
  const index = messages.filter(m => m?.role === 'assistant').length
  const goal = latestGoalFromMessages(messages) ?? lastGoal
  if (goal) lastGoal = goal
  const step = steps[index]
  if (!step) return { kind: 'text', text: '任务完成。', why: 'scenario exhausted at step ' + index }
  const delayMs = typeof step.delayMs === 'number' && step.delayMs > 0 ? step.delayMs : 0
  if (typeof step.tool === 'string') {
    return { kind: 'tool', name: step.tool, args: expandGoalArgs(step.args ?? {}, goal), why: 'scenario step ' + index, ...(delayMs > 0 ? { delayMs } : {}) }
  }
  if (typeof step.text === 'string') {
    return { kind: 'text', text: step.text, why: 'scenario step ' + index, ...(delayMs > 0 ? { delayMs } : {}) }
  }
  return { kind: 'text', text: '任务完成。', why: 'scenario step ' + index + ' unrecognized' }
}

function decide(body) {
  return decideScenario(body) ?? decideDefault(body)
}

function decideDefault(body) {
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
  // A killed host may leave the response socket closed; never crash the mock over it.
  if (res.destroyed || res.writableEnded) return
  const write = text => {
    if (res.destroyed || res.writableEnded) return
    try { res.write(text) } catch { /* client went away */ }
  }
  const send = obj => write('data: ' + JSON.stringify(obj) + '\n\n')
  const base = { id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model }
  try {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    })
  } catch { return }
  for (const delta of deltas) {
    send({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })
  if (usage) send({ ...base, choices: [], usage })
  write('data: [DONE]\n\n')
  try { res.end() } catch { /* client went away */ }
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
      scenario: scenarioFile !== null,
      lastMessages: (body.messages ?? []).slice(-4).map(m => ({ role: m.role, name: m.name, tool_call_id: m.tool_call_id, content: flattenContent(m.content).slice(0, 1200), tool_calls: m.tool_calls })),
      decision,
    }) + '\n')
    const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
    const model = body.model ?? 'mock-model'
    const respond = () => {
      if (decision.kind === 'tool') {
        sse(res, id, model, [
          { role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_mock_' + counter, type: 'function', function: { name: decision.name, arguments: JSON.stringify(decision.args) } }] },
        ], 'tool_calls', usage)
      } else {
        sse(res, id, model, [
          { role: 'assistant', content: decision.text },
        ], 'stop', usage)
      }
    }
    const delayMs = typeof decision.delayMs === 'number' && decision.delayMs > 0 ? decision.delayMs : 0
    if (delayMs > 0) setTimeout(respond, delayMs)
    else respond()
  })
})
server.listen(port, '127.0.0.1', () => {
  fs.writeFileSync(path.join(logDir, 'ready.txt'), String(server.address().port))
  console.log('mock llm listening on http://127.0.0.1:' + port)
})
