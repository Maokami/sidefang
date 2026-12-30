local api = vim.api
local marks = api.nvim_create_namespace('sidefang.review')
local labels = { passed = 'Temporary pass', rejected = 'Rejected here', inconclusive = 'Inconclusive' }
local colors = { passed = 'DiagnosticOk', rejected = 'DiagnosticError', inconclusive = 'DiagnosticWarn' }

local function short(value) return type(value) == 'string' and value:sub(1, 10) or 'unknown' end

local function comparison(add, diff)
  if not diff then
    add('b  Compare saved contracts with a base crate', 'Comment')
    return
  end
  add('Saved contracts · ' .. short(diff.base) .. ' → ' .. short(diff.head), 'Title')
  add('Source text only · generated coverage unknown', 'Comment')
  for _, reason in ipairs(diff.unknowns or {}) do add('Unknown · ' .. reason, 'DiagnosticWarn') end
  if diff.rows and #diff.rows == 0 then add('No changed clauses observed') end
  for _, item in ipairs(diff.rows or {}) do
    add(item.sign .. ' ' .. item.file .. ':' .. item.line .. '  ' .. item.text .. (item.clipped and '…' or ''),
      item.sign == '+' and 'Added' or 'Removed')
  end
  if diff.truncated then add('Showing the first 40 clauses', 'DiagnosticWarn') end
end

local function preview(view, add)
  local selected = view.rows[view.selected]
  local state = selected.review or view.context
  local scope = state and state.scope
  if scope then
    add((scope.owner or 'Owner unknown') .. ' · ' .. (scope.field or 'Field unknown'), 'Title')
  end
  add(view.where .. (view.revision and ' · revision ' .. view.revision or ''), 'Comment')
  if view.original then add('Selected hole · ' .. view.original, 'Title') end
  add('⊢ ' .. (view.claim or (view.revision and 'Claim unavailable' or 'Waiting for the reported goal')), 'Special')
  local cursor
  for i, row in ipairs(view.rows) do
    local status = labels[row.outcome] or (view.checking == i and 'Checking…' or 'Waiting')
    if view.applying == i then status = 'Rechecking…' end
    local ms = row.review and (' · %.2f s'):format(row.review.elapsedMs / 1000) or ''
    local line = add(('%s %-12s  %s%s'):format(i == view.selected and '▸' or ' ', row.id, status, ms), colors[row.outcome])
    if i == view.selected then cursor = line end
  end
  add('Saved verification · not checked', 'Comment')
  add('j/k select   a check and apply   q close', 'Title')
  add('g generated facts   b saved contracts', 'Comment')
  add('Replacement · ' .. selected.id, 'Title')
  if view.original then add('- ' .. view.original, 'Removed') end
  for _, line in ipairs(vim.split(selected.term, '\n', { plain = true })) do add('+ ' .. line, 'Added') end
  if selected.detail and selected.outcome ~= 'passed' then add(selected.detail, 'DiagnosticWarn') end
  for _, line in ipairs(selected.observation or {}) do add(line, 'DiagnosticInfo') end
  if state then
    add('Hole context · theorem diagnostic', 'Title')
    for _, binding in ipairs(state.binding) do add('  ' .. binding) end
    if #state.binding == 0 then add('No local bindings reported', 'Comment') end
    add(state.expected and 'Checker · ' .. short(state.expected.toolchain) or 'Saved identity unavailable', 'Comment')
  end
  if view.goal then
    local goal = view.goal
    local source = goal.source
    local start = add('Enclosing answer · ' .. goal.name .. ' · generated', 'Title')
    if view.focus == 'goal' then cursor = start end
    if source then
      add(vim.fs.basename(vim.uri_to_fname(source.uri)) .. ':' .. (source.range.start.line + 1)
        .. (source.anchor and ' · operation' or ' · line only'), 'Underlined')
    end
    add('⊢ ' .. goal.claim, 'Special')
    for _, given in ipairs(goal.given) do add('Given · ' .. given:gsub('^given ', '')) end
    for _, fact in ipairs(goal.facts) do add('Fact · ' .. fact) end
  end
  return cursor
end

return function(view)
  local lines, highlights = {}, {}
  local function add(text, hl)
    lines[#lines + 1] = text:gsub('[\r\n]', ' ')
    if hl then highlights[#lines] = hl end
    return #lines
  end
  add('Sidefang · Proof Review', 'Title')
  local cursor
  if view.applied then
    local saved = view.applied
    add(saved.scope.owner .. ' · ' .. saved.scope.field, 'Title')
    add(view.where .. ' · applied ' .. saved.selected.id)
    add('Target · ' .. saved.expected.crate .. ' · ' .. short(saved.expected.sources), 'Comment')
    add('Checker · ' .. short(saved.expected.toolchain), 'Comment')
    add(view.status, view.receipt and 'DiagnosticOk' or 'DiagnosticInfo')
    if view.receipt then
      add('Saved crate · assumes dependency contracts', 'Comment')
      add('As checked · ' .. short(view.receipt.receipt.sources))
    end
    add('v verify   r replay   b base   q close', 'Title')
  else
    cursor = preview(view, add)
  end
  if view.message then cursor = add(view.message, 'DiagnosticInfo') end
  if view.focus == 'base' then cursor = #lines + 1 end
  comparison(add, view.diff)
  view.focus = nil
  vim.bo[view.buf].modifiable = true
  api.nvim_buf_set_lines(view.buf, 0, -1, true, lines)
  vim.bo[view.buf].modifiable = false
  api.nvim_buf_clear_namespace(view.buf, marks, 0, -1)
  for line, hl in pairs(highlights) do
    api.nvim_buf_set_extmark(view.buf, marks, line - 1, 0, { line_hl_group = hl })
  end
  api.nvim_win_set_cursor(view.win, { cursor or 1, 0 })
end
