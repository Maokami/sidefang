local api = vim.api
local M = {}

function M.clip(text, width)
  if vim.fn.strdisplaywidth(text) <= width then return text end
  local kept = vim.fn.strcharpart(text, 0, width - 1)
  while kept ~= '' and vim.fn.strdisplaywidth(kept) >= width do
    kept = vim.fn.strcharpart(kept, 0, vim.fn.strchars(kept) - 1)
  end
  return kept .. '…'
end

-- The selected item can be rendered first or be the only field in an answer.
-- Count only goals on its source line in the compiler's original order.
function M.ordinal(result, goal)
  if not goal.line or goal.line == 0 then return '' end
  local total, index = 0, nil
  for _, item in ipairs(result.timeline or result.goals) do
    if item.line == goal.line then
      total = total + 1
      if item.name == goal.name then
        if index then return '' end
        index = total
      end
    end
  end
  return index and ('%d / %d'):format(index, total) or ''
end

function M.owned(panel)
  return api.nvim_win_is_valid(panel.win) and api.nvim_buf_is_valid(panel.buf)
    and api.nvim_win_get_buf(panel.win) == panel.buf
end

function M.matches_input(panel, origin)
  if not origin or not api.nvim_win_is_valid(panel.source)
    or api.nvim_win_get_buf(panel.source) ~= origin.buf
    or api.nvim_buf_get_changedtick(origin.buf) ~= origin.tick then return false end
  local doc = origin.params.textDocument
  return not doc or vim.uri_from_bufnr(origin.buf) == doc.uri
    and #vim.lsp.get_clients({ bufnr = origin.buf, name = 'rattle_lsp', id = origin.client.id }) > 0
end

function M.current(panel, result)
  return M.owned(panel) and not panel.stale and panel.result == result and M.matches_input(panel, result and result.origin)
end

function M.expire(panel, result)
  if not M.owned(panel) or panel.result ~= result or panel.stale then return end
  panel.stale = true
  require('sidefang.progress').invalidate(result.origin.client)
  panel.redraw()
end

local function request(panel, goal, action, path, receive, trace)
  local result = panel.result
  if not M.current(panel, result) then return end
  local origin = result.origin
  local params = vim.tbl_extend('force', origin.params, {
    action = action, revision = result.revision, name = goal.name, claim = goal.claim,
    observation = goal.observation, path = path,
  })
  local function done(err, reply)
    if trace and panel.trace ~= trace then return end
    if not M.current(panel, result) then
      if trace then M.expire(panel, result) end
      return
    end
    if reply and reply.status then return M.expire(panel, result) end
    receive(reply, err and err.message)
    if panel.goals[panel.selected] == goal then panel.redraw() end
  end
  -- Trace checks the whole snapshot. Flush edits in other buffers as well.
  local buf = origin.buf
  if trace then buf = nil end
  if not origin.client:request('proofline/explore', params, done, buf) then
    vim.schedule(function() done({ message = 'Could not query proof references' }) end)
  end
end

local function expand(panel, goal, node)
  if node.branch then
    node.branch = nil
    return
  end
  local pending = { pending = true }
  node.branch = pending
  request(panel, goal, 'children', node.path, function(reply, err)
    if node.branch == pending then node.branch = reply or { error = err } end
  end)
end

function M.toggle(panel)
  local goal = panel.goals and panel.goals[panel.selected]
  if not goal or not goal.proof and not panel.trace then
    return vim.notify('Sidefang · select a goal with an answer')
  end
  if not M.current(panel, panel.result) then return vim.notify('Sidefang · refresh goals') end
  if panel.trace then
    panel.trace, goal.branch = nil, nil
  else
    expand(panel, goal, goal)
  end
  panel.redraw()
  api.nvim_win_set_cursor(panel.win, { panel.headings[panel.selected], 0 })
end

function M.inspect(panel, action)
  local goal = panel.goals and panel.goals[panel.selected]
  if not goal or not goal.observation or action == 'trace' and not goal.proof then
    return vim.notify(action == 'trace' and 'Sidefang · select a goal with a unique answer'
      or 'Sidefang · select one located goal')
  end
  if not M.current(panel, panel.result) then return vim.notify('Sidefang · refresh goals') end
  if panel.trace and panel.trace.pending then return end
  local trace = { goal = goal, pending = true, action = action }
  panel.trace, panel.base = trace, nil
  panel.redraw()
  api.nvim_win_set_cursor(panel.win, { panel.headings[panel.selected], 0 })
  request(panel, goal, action, nil, function(reply, err)
    trace.pending = false
    if action == 'origin' then
      trace.report = reply and reply.report
      trace.note = err or reply and reply.note
    elseif err or not reply or not reply.items then
      trace.error = err or 'No trace returned'
    else
      trace.tree, goal.branch = reply, nil
    end
  end, trace)
end

local function counts(node, printed, width, add)
  local source = 'written ' .. node.written
  local term = 'printed ' .. (printed and type(node.printed) == 'number' and node.printed or 'unavailable')
  local text = source .. ' · ' .. term
  local indent = string.rep(' ', math.min(node.depth * 2 + 2, math.max(0, width - #term)))
  if vim.fn.strdisplaywidth(indent .. text) <= width then
    add(indent .. text, nil, 'Comment')
  else
    add(indent .. source, nil, 'Comment')
    add(indent .. term, nil, 'Comment')
  end
end

local function tree(panel, goal, branch, add, width, trace)
  if branch.pending then return add('  Reading references…', nil, 'Comment') end
  if branch.error then return add('  ' .. branch.error, nil, 'DiagnosticWarn') end
  if #branch.items == 0 and not branch.truncated then return add('  No further source matches', nil, 'Comment') end
  for _, node in ipairs(branch.items) do
    local prefix = string.rep('  ', node.depth)
    local expandable, open = node.expandable, node.branch
    if trace then
      -- A trace carries its own bounded tree. Never reuse a source path to fetch more.
      expandable = node.branch and (#node.branch.items > 0 or node.branch.truncated)
      open = expandable and node.open
    end
    local marker = expandable and (open and '▾ ' or '▸ ') or '↳ '
    local label = prefix .. marker .. node.label
    local detail = node.detail
    if node.declaration and detail ~= 'Depth limit' and detail ~= 'Cycle' and detail ~= 'Already shown' then
      detail = vim.fs.basename(vim.uri_to_fname(node.declaration.uri)) .. ':' .. (node.declaration.range.start.line + 1)
    end
    local target = node.declaration or node
    local text = label .. '  ·  ' .. detail
    local split = trace and vim.fn.strdisplaywidth(text) > width
    local line = add(split and label or text, target, 'Identifier', #label)
    if split then add(prefix .. '  ' .. detail, target, 'Comment') end
    if expandable then
      panel.branches[line] = function()
        if trace then node.open = not node.open else expand(panel, goal, node) end
      end
    end
    if trace then counts(node, trace.evidence == 'printed', width, add) end
    if open then tree(panel, goal, node.branch, add, width, trace) end
  end
  if branch.truncated then add('  More references omitted', nil, 'DiagnosticWarn') end
end

-- Written references. A helper is only a candidate, and neither kind claims
-- that the kernel used it.
local function refs(add, pair, items, note)
  for i, item in ipairs(items) do
    if i > 4 then
      add(('    +%d more · D to explore'):format(#items - 4), nil, 'SidefangMuted')
      break
    end
    pair('    ' .. item.label, note or '', item.declaration or item, 'SidefangLink')
  end
end

local function origin(trace, add)
  add('Compiler origin · experimental', nil, 'SidefangHeading')
  if trace.pending then
    add('  Comparing two fresh trials… · D to leave', nil, 'Comment')
    return
  end
  local r = trace.report
  if not r then
    add('  ' .. (trace.note or 'No producer report'):gsub('%c', ' '), nil, 'DiagnosticWarn')
    return
  end
  add(('  %s · %s trial · no proof verdict'):format(r.compiler:sub(1, 10), r.mode), nil, 'Comment')
  if r.timing then
    add(('  %.1fs total · theorem calls %.1fs + %.1fs'):format(r.timing.total / 1000,
      r.timing.control / 1000, r.timing.producer / 1000), nil, 'Comment')
  end
  add(('  %s · item %s · point %d'):format(r.owner, r.item, r.point), nil, 'Identifier')
  if r.location then
    local range = r.location.range
    local first, last = range.start.line + 1, range['end'].line + 1
    if range['end'].character == 0 then last = last - 1 end
    local span = last > first and ('%d–%d'):format(first, last) or tostring(first)
    local kind = r.expansion and 'Expansion site' or last > first and 'Enclosing span' or 'Statement span'
    local file = vim.fs.basename(vim.uri_to_fname(r.location.uri))
    add(('  ↗ %s · %s:%s · Enter'):format(kind, file, span), r.location, 'SidefangLink')
  else
    add('  No unique written location', nil, 'Comment')
  end
  add('  Answer route · ' .. r.route:gsub('%c', ' '), nil, 'Comment')
  add(('  Claim #%d · %d term nodes'):format(r.root, r.nodes), nil, 'SidefangHeading')
  add('  ⊢ ' .. r.claim:gsub('%c', ' '), nil, 'SidefangClaim')
  if type(r.context) ~= 'table' then
    add('  No recorded binder context', nil, 'Comment')
  else
    add(('  Compiler binders (%d)'):format(#r.context), nil, 'SidefangHeading')
    for _, b in ipairs(r.context) do
      add(('  #%d %s : %s'):format(b.binder, b.name:gsub('%c', ' '), (b.display:gsub('%c', ' '))), nil, 'Comment')
    end
  end
end

-- The entry point is needed by the check, so the key is offered only with it.
function M.entry(client)
  local entry
  for buf in pairs(client.attached_buffers or {}) do
    if api.nvim_buf_is_loaded(buf) and require('sidefang.progress').entry(client, buf) then
      if entry then return nil, 'ambiguous crate entry point' end
      entry = buf
    end
  end
  return entry, not entry and 'open src/main.rt or src/lib.rt first' or nil
end

-- A written projection identifies a root field by name, not a type for its
-- nested path. Show the exact compiler record only when that root is unique.
function M.field_facts(goal)
  if not goal.summary then return end
  local roots, selected = {}, {}
  for i, fact in ipairs(goal.facts) do
    local name = fact:match('^(%S+) :')
    if name then roots[name] = roots[name] == nil and i or false end
  end
  local count = 0
  for _, ref in ipairs(goal.summary.projections) do
    local index = roots[ref.label:match('^[^.]+%.([^.]+)')]
    if index and not selected[index] then
      selected[index], count = true, count + 1
      if count == 3 then break end
    end
  end
  if count > 0 then return selected end
end

function M.render(panel, goal, width, add, pair)
  local trace = panel.trace
  if not goal.proof then
    -- Without an observation the goal itself has no unique place to link from.
    if goal.observation then add('  No unique linked field', nil, 'SidefangWarning') end
    if trace and trace.action == 'origin' then origin(trace, add) end
    return
  end
  pair('  Linked field', vim.fs.basename(vim.uri_to_fname(goal.proof.uri)) .. ':'
    .. (goal.proof.range.start.line + 1), goal.proof, 'SidefangHeading', 'SidefangLink')
  if goal.summary == nil and not panel.stale then
    goal.summary = false
    request(panel, goal, 'summary', nil, function(reply) goal.summary = reply and reply.summary or false end)
  end
  local summary = goal.summary
  local text = summary and summary.preview or ''
  if text ~= '' then
    if vim.fn.strdisplaywidth(text) > width - 4 then
      local tactic = text:match('^(%a+ only) %(')
      text = tactic and tactic .. ' (…)' or M.clip(text, width - 4)
    end
    add('    ' .. text, goal.proof, 'String')
  end
  if trace and trace.action == 'origin' then
    origin(trace, add)
    if trace.report or trace.pending then return true end
  end
  require('sidefang.revisit').render(panel, goal, add)
  if trace and trace.tree then
    local reply = trace.tree
    local printed = reply.evidence == 'printed'
    add(printed and 'Trace · source candidates + printed terms' or 'Trace · source candidates only', nil, 'SidefangHeading')
    add('  Counts only · no ordering or proof verdict', nil, 'Comment')
    if reply.note and reply.note ~= '' then
      add('  ' .. reply.note:gsub('%c', ' '), nil, printed and 'Comment' or 'DiagnosticWarn')
    end
    add('  Space expand/collapse · Enter jump', nil, 'Comment')
    tree(panel, goal, reply, add, width, reply)
    return true
  elseif trace and trace.pending then
    add('  Checking trace…', nil, 'Comment')
  elseif trace and trace.error then
    add('  Trace unavailable · ' .. trace.error:gsub('%c', ' '), nil, 'DiagnosticWarn')
  end
  if goal.branch then
    add('Dependencies · source candidates', nil, 'SidefangHeading')
    add('  Space expand/collapse · Enter jump', nil, 'Comment')
    tree(panel, goal, goal.branch, add, width)
    return true
  end
  if not summary then return end
  local found = #summary.projections + #summary.helpers
  if found > 0 then add('  Source references', nil, 'SidefangHeading') end
  refs(add, pair, summary.projections)
  refs(add, pair, summary.helpers, 'helper candidate')
  if summary.truncated then add('    More references omitted', nil, 'SidefangWarning') end
end

function M.verify(panel)
  local result = panel.result
  if not M.current(panel, result) or not result.revision then return vim.notify('Sidefang · refresh goals first') end
  local client = result.origin.client
  local entry, why = M.entry(client)
  if not entry then return vim.notify('Sidefang · ' .. why) end
  require('sidefang.progress').verify(entry, client, result.revision, function(stale)
    if stale or not M.current(panel, result) then M.expire(panel, result) end
  end)
end

return M
