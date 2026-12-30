local api = vim.api
local panels = {}
local focus = require('sidefang.focus')
local holes = require('sidefang.holes')
local live = require('sidefang.live')
local inputs = require('sidefang.inputs')
-- Defines the highlight groups, which the source-only view needs as well.
local progress = require('sidefang.progress')
local M = {}
local ns = api.nvim_create_namespace('SidefangInfo')

function M.panel()
  local panel = panels[api.nvim_get_current_tabpage()]
  if panel and focus.owned(panel) then return panel end
end

function M.refresh_evidence(client, revision)
  for _, panel in pairs(panels) do
    local result = panel.result
    if not panel.stale and focus.owned(panel) and result and result.origin
      and result.origin.client == client and result.revision then
      if revision and result.revision < revision then
        panel.stale = true
        live.bar(panel, 'stale')
      end
      panel.redraw()
    end
  end
end

local function difference(panel, base, selected)
  local result = panel.result
  local cached = result.diffs or {}
  result.diffs = cached
  cached[base] = cached[base] or {}
  if cached[base][selected] then return cached[base][selected] end
  local entry = {}
  cached[base][selected] = entry
  local origin = result.origin
  local function terms(g) return { owner = result.owner, given = g.given, facts = g.facts } end
  local sent = origin.client:request('proofline/compare', { base = terms(base), selected = terms(selected) },
    function(err, difference)
      entry.error, entry.diff = err and err.message, difference
      if focus.owned(panel) and panel.result == result and panel.base == base
        and panel.goals[panel.selected] == selected then panel.redraw() end
    end, origin.buf)
  if not sent then entry.error = 'Could not compare goals' end
  return entry
end

local driver_labels = {
  responded = 'Typed driver responded',
  reused = 'Typed result · cached or shared',
  configured = 'Driver configured · no check',
  disabled = 'No typed driver',
  failed = 'Typed check failed',
  unavailable = 'Typed driver unavailable',
}

-- Every state is legible without its color. Only a current receipt for the
-- attached crate says "current".
local crate_labels = {
  checking = { 'Checking crate theorem…', 'SidefangPending' },
  verified = { 'Crate theorem current · under dependency contracts', 'SidefangTheorem' },
  rejected = { 'Crate · theorem check rejected', 'SidefangProblem' },
  unavailable = { 'Crate · theorem check unavailable', 'SidefangWarning' },
  detached = { 'Crate · detached check only', 'SidefangWarning' },
  superseded = { 'Crate · check superseded', 'SidefangWarning' },
  none = { 'Crate · no current check', 'SidefangMuted' },
}

local function place(uri, line)
  return vim.fs.basename(vim.uri_to_fname(uri)) .. ':' .. (line + 1)
end

-- Late replies insert rows. Keep the reader's row under the cursor, and the
-- same distance to the top of the window.
local function keep(panel, lines)
  local function name(line)
    return line and (line:gsub('^(%s*)▾ ', '%1▸ '):gsub('  ·  preview$', ''):gsub('  ·  by field name$', ''))
  end
  local win = panel.win
  local view = api.nvim_win_call(win, vim.fn.winsaveview)
  local old = api.nvim_buf_get_lines(panel.buf, 0, -1, false)
  local text, nth = name(old[view.lnum]), 0
  for i = 1, view.lnum do if name(old[i]) == text then nth = nth + 1 end end
  return function()
    local row = math.min(view.lnum, #lines)
    if text and text ~= '' then
      local seen = 0
      for i, line in ipairs(lines) do
        if name(line) == text then
          seen = seen + 1
          if seen == nth then row = i; break end
        end
      end
    end
    view.topline = view.topline == 1 and 1 or math.max(1, view.topline + row - view.lnum)
    view.lnum = row
    api.nvim_win_call(win, function() vim.fn.winrestview(view) end)
  end
end

local function draw(panel, rows, diagnostics, native, result, again)
  if panel and not focus.owned(panel) then return end
  local lines, links, marks, actions, headings = {}, {}, {}, {}, {}
  local full = 64
  if panel then
    full = api.nvim_win_get_width(panel.win) - vim.fn.getwininfo(panel.win)[1].textoff
  end
  local width = math.max(20, full)
  local function add(text, item, hl, stop, start)
    lines[#lines + 1] = text
    links[#lines] = item
    if hl then marks[#marks + 1] = { #lines - 1, hl, stop or #text, start or 0 } end
    return #lines
  end
  -- Two facts share a row when they fit. Otherwise the second gets its own.
  local function pair(left, right, item, hl, right_hl)
    local gap = width - vim.fn.strdisplaywidth(left .. right)
    if right == '' then return add(left, item, hl) end
    if gap < 2 then
      local line = add(left, item, hl)
      local indent = left:match('^ *') .. '  '
      add(indent .. right, item, right_hl or 'SidefangMuted')
      return line
    end
    local line = add(left .. (' '):rep(gap) .. right, item, hl, #left)
    marks[#marks + 1] = { line - 1, right_hl or 'SidefangMuted', #lines[line], #lines[line] - #right }
    return line
  end
  local function toggle(key) panel.expanded[key] = not panel.expanded[key] end
  local function fold(key, open, label, hl)
    add((open and '▾ ' or '▸ ') .. label, nil, hl or 'SidefangHeading')
    actions[#lines] = function() panel.folds[key] = not open end
  end
  local function term(value)
    local long = vim.fn.strdisplaywidth(value) > width - 5
    local open = panel.expanded[value]
    local prefix = long and (open and '  ▾ ' or '  ▸ ') or '    '
    local text = long and not open and focus.clip(value, width - 5) or value
    add(prefix .. text, nil, 'Type', #prefix + (text:find(' : ', 1, true) or 1) - 1)
    if long then actions[#lines] = function() toggle(value) end end
  end

  local current
  for _, item in ipairs(rows) do
    if item.current then current = item end
  end
  -- Checker reports for this line stay outside every fold. A theorem report
  -- that the trial already lists is shown once, there.
  local function reports()
    for _, d in ipairs(diagnostics) do
      local waiting = result and result.remaining and not result.origin
      if d.source ~= 'Rattle theorem' or not (waiting or result and result.issues and #result.issues > 0) then
        add('! ' .. (d.source or 'Diagnostic'), nil, 'SidefangWarning')
        for _, line in ipairs(vim.split(d.message, '\n', { plain = true })) do add('  ' .. line) end
      end
    end
  end
  local function related()
    if current then
      add('▶ ' .. current.label, current, 'SidefangTitle')
      if current.hint ~= '' then add('  ' .. current.hint, current) end
    end
    local group
    for _, item in ipairs(rows) do
      if group ~= item.kind then
        group = item.kind
        add('')
        add(group:upper(), nil, 'SidefangHeading')
      end
      local label = item.kind == 'contract' and item.snippet or item.label
      add(('  %s  ·  %s'):format(label, place(item.uri, item.range.start.line)), item, 'SidefangLink', #label + 2)
      if item.hint ~= '' and not item.current then add('    ' .. item.hint, item) end
    end
  end

  if panel then panel.branches = {} end
  local fresh = panel and not again and (panel.result ~= result or panel.drawn ~= panel.serial)
  if panel and panel.result ~= result then
    panel.result, panel.base, panel.trace, panel.stale = result, nil, nil, false
    if result and result.selectedStep and result.selectedStep.count == 0 and not result.answer then
      panel.selected = 0
    end
  end
  if result then
    panel.baseLines = {}
    local step, origin = result.selectedStep, result.origin
    local finished = result.timeline ~= nil
    local goals = vim.list_slice(result.goals)
    local focused = result.focus
    local preferred = result.preferred or (not focused and not step and current and current.label)
    for i, g in ipairs(goals) do
      if g.name == preferred then
        table.insert(goals, 1, table.remove(goals, i))
        break
      end
    end
    if fresh and origin then
      -- A suggested display order is not evidence that the cursor hit an operation.
      local choice = panel.target or panel.choice
      panel.target, panel.choice = nil, nil
      if focused then
        panel.selected = 0
        if #focused == 1 then
          for i, g in ipairs(goals) do
            if g.name == focused[1] then panel.selected = i end
          end
        elseif #focused == 0 and not step and #goals == 1 and not goals[1].step then
          panel.selected = 1 -- A line-only goal can be read without moving its peer.
        end
      elseif panel.selected > #goals then panel.selected = 1 end
      if choice then
        for i, g in ipairs(goals) do
          if vim.deep_equal(g.observation, choice) then panel.selected, panel.choice = i, choice end
        end
      end
    end
    local selected = goals[panel.selected]

    -- Where, then what kind of evidence.
    local source = selected and selected.source
    local at = source and (source.anchor or source.range.start)
    local target = at and { uri = source.uri, range = { start = at, ['end'] = at } }
    local where = at and place(source.uri, at.line) .. (selected.step and '' or ' · line only') or ''
    if not at and origin and origin.params.textDocument then
      where = place(origin.params.textDocument.uri, origin.params.position.line)
    end
    if result.owner then pair(result.owner, where, target, 'SidefangTitle', target and 'SidefangLink') end
    -- In an answer the list holds that field's goal alone. A total would then
    -- contradict the goal's place among the reports for its line.
    local mode = ((result.remaining or panel.remaining) and 'Remaining goals' or 'Generated goals')
      .. (#goals > 0 and not result.answer and (' (%d)'):format(#goals) or '')
    local check = origin and not panel.stale and result.revision
      and progress.crate(origin.client, result.revision)
    local state = check and check.state or 'none'
    if origin then
      pair(mode, crate_labels[state][1], nil, 'SidefangHeading', crate_labels[state][2])
    else
      add(mode, nil, 'SidefangHeading')
    end

    -- Anything that limits the rows below comes before them.
    if panel.stale then add('Stale view · refresh before using links', nil, 'SidefangWarning') end
    if check and (state == 'rejected' or state == 'unavailable' or state == 'detached') then
      add('  ' .. (vim.trim(check.status):match('^[^\r\n]+') or 'No theorem result'), nil, crate_labels[state][2])
    end
    if result.detached then add('Detached snapshot · BUILD not used', nil, 'SidefangWarning') end
    if result.driver == 'unavailable' or result.driver == 'failed' then
      add(driver_labels[result.driver], nil, 'SidefangWarning')
    end
    if (result.unlocated or 0) > 0 then
      add(('! %d without a source line in this function'):format(result.unlocated), nil, 'SidefangWarning')
    end
    -- A completed trial with goals explains itself. Otherwise the reason leads.
    local issues = result.issues or {}
    if not finished or #goals == 0 and #issues == 0 then
      for _, line in ipairs(vim.split(result.status, '\n', { plain = true })) do
        add(line, nil, origin and not finished and 'SidefangWarning' or 'SidefangMuted')
      end
    end
    if result.answer and #goals == 0 then add('  Field · ' .. result.answer, nil, 'SidefangHeading') end
    reports()

    local chosen, index, count = holes.selected(result)
    local function showIssue(issue)
      local hole = issue.diagnostic.code == 'hole'
      local spot = issue.file .. ':' .. (issue.range.start.line + 1)
      local label = chosen == issue and ('Hole %d / %d'):format(index, count) or hole and 'Hole' or 'Compiler diagnostic'
      local name = hole and holes.name(issue)
      if name then label = label .. ' · ' .. focus.clip(name, math.max(8, width - #label - 3)) end
      pair(label, spot, issue, 'SidefangProblem', 'SidefangLink')
      local message = vim.split(issue.diagnostic.message, '\n', { plain = true })
      local claim = hole and message[1]:match('^this hole needs `(.*)`$')
      if claim then
        add('  ⊢ ' .. claim, issue, 'SidefangClaim')
        table.remove(message, 1)
      end
      -- The hole under the cursor is being worked on. Others keep their goal
      -- in view and their context one key away.
      local open = not claim or chosen == issue
      if claim and #message > 0 then
        local key = ('%s:%d:%d'):format(issue.uri, issue.range.start.line, issue.range.start.character)
        if panel.expanded[key] ~= nil then open = panel.expanded[key] end
        add((open and '  ▾ ' or '  ▸ ') .. ('Context (%d)'):format(#message), nil, 'SidefangHeading')
        actions[#lines] = function() panel.expanded[key] = not open end
      end
      if open then
        for _, line in ipairs(message) do add('    ' .. line, issue) end
      end
    end
    if chosen then showIssue(chosen) end
    for _, issue in ipairs(issues) do
      if issue ~= chosen then showIssue(issue) end
    end

    local function compare(base, g)
      add('  Base · ' .. base.name, nil, 'DiffDelete')
      add('  ⊢ ' .. base.claim, nil, 'SidefangClaim')
      panel.baseLines[#lines] = true
      add('  Selected · ' .. g.name, nil, 'DiffAdd')
      add('  ⊢ ' .. g.claim, nil, 'SidefangClaim')
      for _, hint in ipairs(g.hints or {}) do add('  ! ' .. hint, nil, 'SidefangWarning') end
      local entry = difference(panel, base, g)
      if not entry.diff then return add(entry.error or 'Comparing…', nil, 'SidefangMuted') end
      local function group(label, key)
        local parts = entry.diff[key]
        local left, right, common = parts.removed, parts.added, parts.common
        add(label .. ' · exact text', nil, 'SidefangHeading')
        local function side(title, values, hl)
          if #values == 0 then return end
          add(('  %s (%d)'):format(title, #values), nil, hl)
          for _, value in ipairs(values) do
            term(value)
            if values == left then panel.baseLines[#lines] = true end
          end
        end
        side('− Base only', left, 'DiffDelete')
        side('+ Selected only', right, 'DiffAdd')
        if #common == 0 then return add('  Common (0)', nil, 'SidefangMuted') end
        local id = 'common:' .. key
        add((panel.expanded[id] and '▾ ' or '▸ ') .. ('Common (%d)'):format(#common), nil, 'SidefangMuted')
        actions[#lines] = function() toggle(id) end
        if panel.expanded[id] then
          for _, value in ipairs(common) do term(value) end
        end
      end
      group('Given', 'given')
      group('Assumptions', 'facts')
    end
    local function goal(g)
      add('  ⊢ ' .. g.claim, target, 'SidefangClaim')
      for _, hint in ipairs(g.hints or {}) do add('  ! ' .. hint, nil, 'SidefangWarning') end
      local exploring = focus.render(panel, g, width, add, pair)
      if #g.given > 0 then
        add((panel.expanded.given and '  ▾ ' or '  ▸ ') .. ('Given (%d)'):format(#g.given), nil, 'SidefangHeading')
        actions[#lines] = function() toggle('given') end
        if panel.expanded.given then
          for _, value in ipairs(g.given) do term(value) end
        end
      end
      local all = panel.expanded.facts or #g.facts <= 3
      local preview = not all and not exploring
      local matches = preview and focus.field_facts(g)
      local marker = #g.facts <= 3 and '  ' or (all and '  ▾ ' or '  ▸ ')
      add(marker .. ('Assumptions (%d)'):format(#g.facts)
        .. (matches and '  ·  by field name' or preview and '  ·  preview' or ''), nil, 'SidefangHeading')
      if #g.facts > 3 then actions[#lines] = function() toggle('facts') end end
      for i, fact in ipairs(g.facts) do
        if all or matches and matches[i]
          or preview and not matches and (i > #g.facts - 2 or fact:match('^requires :')) then term(fact) end
      end
    end
    panel.goals = goals
    if panel.trace and (panel.stale or panel.base or panel.trace.goal ~= selected) then
      panel.trace = nil
    end
    if origin and not panel.stale and selected and (panel.choice
        or focused and #focused == 1 and focused[1] == selected.name) then
      require('sidefang.workbench').follow(panel, selected)
    end
    if step and #goals > 0 and step.count == 0 and not result.answer then
      add('No goal matched ' .. step.label .. ' · others on this line', nil, 'SidefangWarning')
    elseif focused and #focused ~= 1 and #goals > 0 and not selected then
      add((#focused == 0 and 'No operation selected' or #focused .. ' goals at cursor')
        .. ' · choose a goal', nil, 'SidefangMuted')
    end
    if panel.base then add('Base: ' .. panel.base.name .. '  ·  d clear', nil, 'SidefangMuted') end
    for i, g in ipairs(goals) do
      local open = panel.selected == i
      local note = g.line == 0 and (g.missingSource and 'no source' or 'no line') or focus.ordinal(result, g)
      local full_note = note .. ' on line ' .. g.line
      if open and g.line > 0 and note ~= '' and vim.fn.strdisplaywidth(g.name .. full_note) + 4 <= width then
        note = full_note
      end
      headings[i] = pair((open and '▾ ' or '▸ ') .. g.name, note, nil,
        open and 'SidefangTitle' or 'SidefangLink', g.line == 0 and 'SidefangWarning')
      actions[#lines] = function() panel.choose(open and 0 or i) end
      actions[headings[i]] = actions[#lines]
      if open then
        if panel.base and panel.base ~= g then compare(panel.base, g) else goal(g) end
      end
    end

    if origin then
      add('')
      local open = panel.folds.details == true
      fold('details', open, 'Check details')
      if open then
        local function trial(report, label)
          local facts = { label }
          if report.reused then facts[#facts + 1] = 'reused' elseif report.held then facts[#facts + 1] = 'rechecked in session' end
          if report.worker then facts[#facts + 1] = 'worker ' .. report.worker end
          if report.proofState and report.revision then facts[#facts + 1] = 'snapshot ' .. report.revision end
          if #facts > 1 or result.liveTrial then add('  ' .. table.concat(facts, ' · '), nil, 'SidefangMuted') end
          for _, line in ipairs(vim.split(report.status, '\n', { plain = true })) do add('  ' .. line, nil, 'SidefangMuted') end
          if driver_labels[report.driver] then add('  ' .. driver_labels[report.driver], nil, 'SidefangMuted') end
        end
        trial(result, result.liveTrial and 'Generated goal' or 'Trial')
        if result.liveTrial then trial(result.liveTrial, 'Current answer') end
        if state == 'verified' then
          for _, line in ipairs(vim.split(check.status, '\n', { plain = true })) do add('  ' .. line, nil, 'SidefangMuted') end
        end
        if step then
          local label, color = progress.describe(step)
          add(('  %s · %s · %s'):format(step.kind, step.label, label), nil, color)
        end
        if target then
          add(('  ↗ %s · %s'):format(place(source.uri, at.line), selected.step
            and ('step %s · column %d'):format(selected.step, at.character + 1) or 'line only'), target, 'SidefangLink')
        end
      end
    end
  end

  -- Inferred links are the whole view without a trial, and its fallback when
  -- the trial has no goal to show. A short recheck does not reopen them.
  local shown = result and #result.goals + #(result.issues or {}) > 0
  if panel and result and (shown or not result.origin and panel.settled) then
    if result.origin then panel.settled = true end
    if #rows > 0 then
      local open = panel.folds.related == true
      fold('related', open, ('Related source (%d) · inferred'):format(#rows))
      if open then related() end
    end
  else
    if result then panel.settled = false end
    if result then add('') end
    local folded = result and panel.folds.fallback == false
    local title = native and 'AnTT  ·  checker diagnostics' or 'Sidefang  ·  inferred links'
    if result and result.origin and #rows > 0 then
      fold('fallback', not folded, ('Related source (%d) · inferred'):format(#rows))
    else
      add(title, nil, 'SidefangTitle')
    end
    if not result then
      if panel and panel.stale then add('Stale view · refresh before using links', nil, 'SidefangWarning') end
      reports()
    end
    if native then
      if #diagnostics == 0 then add('No checker diagnostic on this line') end
    elseif #rows == 0 then
      add('No linked declaration here')
    elseif not folded then
      if not result then add('') end
      related()
    end
  end

  if panel and result and result.origin then
    local g = panel.goals[panel.selected]
    local keys = { panel.stale and 'Enter fold' or 'Enter fold/jump' }
    if panel.pinned then keys[#keys + 1] = 'p resume' end
    if panel.stale then
      if not panel.pinned then keys[#keys + 1] = ':RattleGoals refresh' end
    else
      if #panel.goals > 1 then vim.list_extend(keys, { '[g ]g goals', 'd diff' }) end
      if holes.selected(result) then keys[#keys + 1] = '[h ]h holes' end
      if g and g.proof then keys[#keys + 1] = 'D deps' end
      if g and g.proof and g.observation then keys[#keys + 1] = 'E trace' end
      if g and g.observation and vim.env.SIDEFANG_ORIGIN_BUILD and vim.env.SIDEFANG_CHECKER_BUILD then
        keys[#keys + 1] = 'O origin'
      end
      if result.timeline and #result.timeline > 0 then keys[#keys + 1] = 't list' end
      if result.revision and focus.entry(result.origin.client) then keys[#keys + 1] = 'v verify crate' end
    end
    keys[#keys + 1] = '? help'
    add('')
    local row = ''
    for _, key in ipairs(keys) do
      local longer = row == '' and key or row .. ' · ' .. key
      if vim.fn.strdisplaywidth(longer) > width then
        add(row, nil, 'SidefangMuted')
        longer = key
      end
      row = longer
    end
    add(row, nil, 'SidefangMuted')
  end
  if not panel then
    vim.lsp.util.open_floating_preview(lines, 'markdown', { border = 'rounded', max_width = 86, max_height = 24 })
    return
  end
  -- A status can carry a compiler message with its own line breaks.
  for i, line in ipairs(lines) do lines[i] = line:gsub('[\r\n]', ' ') end
  local restore = not fresh and keep(panel, lines)
  panel.drawn = panel.serial
  panel.links, panel.actions, panel.headings = links, actions, headings
  panel.redraw = function() draw(panel, rows, diagnostics, native, result, true) end
  vim.bo[panel.buf].modifiable = true
  api.nvim_buf_set_lines(panel.buf, 0, -1, false, lines)
  vim.bo[panel.buf].modifiable = false
  api.nvim_buf_clear_namespace(panel.buf, ns, 0, -1)
  for _, m in ipairs(marks) do
    api.nvim_buf_set_extmark(panel.buf, ns, m[1], m[4], { hl_group = m[2], end_col = m[3] })
  end
  if restore then restore()
  elseif api.nvim_get_current_win() ~= panel.win then api.nvim_win_set_cursor(panel.win, { 1, 0 }) end
end

local function clear_progress(panel)
  if panel and panel.progress_buf then
    progress.clear(panel.progress_buf)
    panel.progress_buf = nil
  end
end

local function ask(panel, win, reason)
  win = win or api.nvim_get_current_win()
  if not api.nvim_win_is_valid(win) or (panel and panel.win == win) then return end
  local source = api.nvim_win_get_buf(win)
  local cursor = api.nvim_win_get_cursor(win)
  local client = vim.lsp.get_clients({ bufnr = source, name = 'rattle_lsp' })[1]
  local native = vim.lsp.get_clients({ bufnr = source, name = 'antt' })[1]
  local trial = panel and panel.remaining ~= nil and client and api.nvim_buf_get_commands(source, {}).RattleGoals
  if panel then
    live.cancel(panel)
    if not reason or panel.follow ~= source then panel.follow = nil end
    live.bar(panel)
  end
  local proof = trial and live.proof(panel, source)
  local remaining = trial and (panel.remaining or panel.follow == source)
  if panel and (not trial or panel.progress_buf ~= source) then clear_progress(panel) end
  if panel and (native or not client) then panel.input, panel.request, panel.stale = nil, nil, false end
  if native then
    if panel then panel.source = win end
    draw(panel, {}, vim.diagnostic.get(source, { lnum = cursor[1] - 1 }), true)
    return
  end
  if not client then
    if panel then draw(panel, {}, {}) end
    return
  end
  local params = vim.lsp.util.make_position_params(win, client.offset_encoding)
  local tick = api.nvim_buf_get_changedtick(source)
  local input = { client = client, buf = source, tick = tick, params = params, cursor = cursor }
  if proof then
    input.stamps = inputs(client)
    -- The user may enter the panel or leave Insert mode before a redraw.
    input.insert = api.nvim_get_current_win() == win and vim.fn.mode() == 'i'
  end
  local serial
  if panel then
    panel.request = input
    panel.serial = panel.serial + 1
    serial = panel.serial
    input.win, input.serial = win, serial
  end
  local function render(rows, result)
    if panel and (not focus.owned(panel) or panel.serial ~= serial or panel.request ~= input or panel.pinned) then return end
    if proof and not vim.deep_equal(inputs(client), input.stamps) then return end
    if not api.nvim_win_is_valid(win) or api.nvim_win_get_buf(win) ~= source
      or api.nvim_buf_get_changedtick(source) ~= tick or not vim.deep_equal(api.nvim_win_get_cursor(win), cursor) then return end
    if api.nvim_get_current_win() ~= win and (not panel or api.nvim_get_current_win() ~= panel.win) then return end
    if panel then
      if panel.input ~= input then panel.stale = false end
      panel.input, panel.source, panel.encoding = input, win, client.offset_encoding
    end
    draw(panel, rows, vim.diagnostic.get(source, { lnum = params.position.line }), false, result)
  end
  local rows, result = {}, nil
  client:request('proofline/info', params, function(err, items)
    if err then return vim.notify(err.message, vim.log.levels.ERROR) end
    rows = items
    render(rows, result)
  end, source)
  if not trial then return end
  local paired = panel.paired
  if paired and paired.win == win and not panel.stale and vim.deep_equal(paired.cursor, cursor) then
    panel.target = paired.observation
  end
  panel.paired = nil
  local key = table.concat({ client.id, source, tick, cursor[1], cursor[2], tostring(remaining) }, ':')
  if panel.key ~= key then
    panel.key, panel.selected, panel.expanded, panel.choice = key, 1, {}, nil
  end
  result = { status = 'Checking line ' .. cursor[1] .. '…', goals = {}, remaining = remaining }
  if proof and remaining then live.bar(panel, 'checking…') end
  render(rows, result)
  local finish_progress = function() end
  if vim.bo[source].filetype == 'rattle' then
    panel.progress_buf = source
    finish_progress = progress.start(source, cursor[1], remaining, params, client)
  end
  local pending = { serial = serial, win = win, buf = source, tick = tick, cursor = cursor }
  panel.pending = pending
  local function finish(err, reply, live_trial)
    if panel.pending == pending then panel.pending = nil end
    if proof and (panel.serial ~= serial or panel.pinned or panel.request ~= input
      or not focus.owned(panel) or not vim.deep_equal(input.stamps, inputs(client))) then return end
    if not err and not progress.observe(client, reply) then
      err = { message = 'Sources changed, refresh goals' }
    end
    finish_progress(err, reply)
    result = err and { status = err.message, goals = {} } or reply
    result.origin, result.remaining = input, remaining and not live_trial
    if not err then result.liveTrial = live_trial end
    if proof and remaining then live.finish(panel, not err and live_trial or result) end
    render(rows, result)
  end
  local request = vim.tbl_extend('force', params, { remaining = remaining, panel = panel.win })
  if proof and reason and not live.enabled() then
    request.cachedOnly = true
  elseif proof and remaining then
    if reason == 'edit' then request.live = true
    elseif reason == 'cursor' then request.cachedOnly = true end
  end
  local function receive(err, reply)
    if proof and remaining and not panel.remaining and not err and reply and panel.serial == serial
      and panel.request == input and not panel.pinned and live.restore(client, params, reply, finish) then return end
    finish(err, reply)
  end
  if not client:request('proofline/goals', request, receive) then
    finish({ message = 'Could not request Rattle goals' })
  end
end

local function pin(panel)
  if not panel then return vim.notify('Open :RattleInfo first') end
  panel.pinned = not panel.pinned
  live.cancel(panel)
  live.bar(panel)
  if not panel.pinned then
    if panel.source and api.nvim_win_is_valid(panel.source) then api.nvim_set_current_win(panel.source) end
    ask(panel)
  elseif panel.redraw then
    panel.redraw()
  end
end

function M.visit(origin, target, encoding)
  local win = origin
  for _, w in ipairs(api.nvim_tabpage_list_wins(0)) do
    if api.nvim_win_get_config(w).relative == '' and vim.uri_from_bufnr(api.nvim_win_get_buf(w)) == target.uri then
      win = w
      break
    end
  end
  api.nvim_set_current_win(win)
  -- Unloading the source can discard edits and changes the input revision.
  if vim.uri_from_bufnr(0) ~= target.uri
    and ((not vim.o.hidden and vim.bo.bufhidden == '') or vim.bo.bufhidden:match('^[udw]')) then
    vim.cmd.split()
  end
  return vim.lsp.util.show_document(target, encoding, { focus = true })
end

local function open(remaining)
  local tab = api.nvim_get_current_tabpage()
  local old = M.panel()
  if old then
    if remaining == nil then return api.nvim_win_close(old.win, true) end
    if old.remaining ~= remaining then clear_progress(old) end
    old.remaining = remaining
    if old.pinned then
      old.source = api.nvim_get_current_win()
      pin(old)
    else
      ask(old)
    end
    return
  end
  local buf = api.nvim_create_buf(false, true)
  local win = api.nvim_open_win(buf, false, { split = 'right', width = math.min(64, math.floor(vim.o.columns * 0.42)) })
  local panel = { buf = buf, win = win, source = api.nvim_get_current_win(), serial = 0, links = {}, remaining = remaining, folds = {} }
  panels[tab] = panel
  vim.bo[buf].bufhidden = 'wipe'
  vim.bo[buf].filetype = 'sidefang'
  vim.bo[buf].swapfile = false
  vim.bo[buf].modifiable = false
  vim.wo[win].wrap = true
  vim.wo[win].linebreak = true
  vim.wo[win].breakindent = true
  vim.wo[win].signcolumn = 'no'
  vim.wo[win].number = false
  vim.wo[win].relativenumber = false
  -- Rows below the text belong to no file. Only this window drops their marks.
  local chars = vim.go.fillchars
  api.nvim_set_option_value('fillchars', (chars == '' and '' or chars .. ',') .. 'eob: ', { scope = 'local', win = win })
  live.bar(panel)
  local function forget()
    if panels[tab] ~= panel then return end
    panels[tab] = nil
    live.cancel(panel)
    clear_progress(panel)
  end
  api.nvim_create_autocmd('WinClosed', { pattern = tostring(win), once = true, callback = forget })
  api.nvim_create_autocmd('BufWipeout', { buffer = buf, once = true, callback = forget })
  local bind = require('sidefang.keys').panel(buf)
  local function map(key, action)
    bind(key, function()
      if api.nvim_get_current_win() == win and focus.owned(panel) then action() end
    end)
  end
  map('q', function() api.nvim_win_close(win, true) end)
  map('p', function() pin(panel) end)
  map('<Tab>', function()
    if api.nvim_win_is_valid(panel.source) then api.nvim_set_current_win(panel.source) end
  end)
  panel.choose = function(i)
    panel.selected = i
    panel.choice = panel.goals[i] and panel.goals[i].observation
  end
  require('sidefang.explore').attach(panel, map)
  map('E', function() focus.inspect(panel, 'trace') end)
  map('O', function() focus.inspect(panel, 'origin') end)
  map('v', function() focus.verify(panel) end)
  map(']h', function() holes.jump(panel, 1) end)
  map('[h', function() holes.jump(panel, -1) end)
  map('d', function()
    if not panel.result or #panel.goals < 2 then return end
    if panel.base then
      panel.base = nil
    elseif panel.selected > 0 then
      panel.base = panel.goals[panel.selected]
      panel.choose(panel.selected % #panel.goals + 1)
    else
      return
    end
    panel.redraw()
    api.nvim_win_set_cursor(win, { panel.headings[panel.selected] or 1, 0 })
  end)
  for key, delta in pairs({ [']g'] = 1, ['[g'] = -1 }) do
    map(key, function()
      if not panel.headings or #panel.headings == 0 then return end
      local line, index = api.nvim_win_get_cursor(win)[1], 0
      for i, heading in ipairs(panel.headings) do
        if heading <= line then index = i end
      end
      panel.choose(index == 0 and (delta > 0 and 1 or #panel.headings)
        or (index + delta - 1) % #panel.headings + 1)
      panel.redraw()
      api.nvim_win_set_cursor(win, { panel.headings[panel.selected], 0 })
    end)
  end
  map('<CR>', function()
    local line = api.nvim_win_get_cursor(win)[1]
    local action = panel.actions and panel.actions[line]
    if action then
      local selected = panel.selected
      action()
      panel.redraw()
      if selected ~= panel.selected and panel.selected ~= 0 then line = panel.headings[panel.selected] end
      api.nvim_win_set_cursor(win, { line, 0 })
      return
    end
    if panel.input and not panel.stale and not focus.matches_input(panel, panel.input) then
      panel.stale = true
      panel.redraw()
    end
    if panel.stale then return vim.notify('Sidefang · stale view, refresh before jumping') end
    local target = panel.links[line]
    if not target or not api.nvim_win_is_valid(panel.source) then return end
    if target.diagnostic and target.diagnostic.code == 'hole' then return holes.jump(panel, 0) end
    M.visit(panel.source, target, panel.encoding)
  end)
  ask(panel)
end

function M.attach(buf)
  if vim.bo[buf].filetype == 'rattle' or (vim.bo[buf].filetype == 'antt'
      and api.nvim_buf_get_name(buf):find('/proofs/', 1, true)
      and #vim.lsp.get_clients({ bufnr = buf, name = 'antt' }) == 0) then
    if vim.bo[buf].filetype == 'antt' then
      api.nvim_buf_create_user_command(buf, 'RattleTry', function(opts)
        require('sidefang.try').run(buf, opts)
      end, { force = true, bang = true, nargs = '*' })
      api.nvim_buf_create_user_command(buf, 'RattleReview', function(opts)
        require('sidefang.review').run(buf, opts.fargs[1])
      end, { force = true, nargs = '?', complete = 'file', desc = 'Review proposed terms at a reported proof hole' })
      api.nvim_buf_create_user_command(buf, 'RattleSuggest', function(opts)
        require('sidefang.try').run(buf, { suggest = true, inspect = opts.bang })
      end, { force = true, bang = true, desc = 'Preview a source hint, or inspect its declaration with !' })
    end
    api.nvim_buf_create_user_command(buf, 'RattleRevisit', function()
      require('sidefang.revisit').choose(buf)
    end, { force = true })
    api.nvim_buf_create_user_command(buf, 'RattleWorkbench', function()
      require('sidefang.workbench').open()
    end, { force = true })
    api.nvim_buf_create_user_command(buf, 'RattleGoals', function(opts) open(opts.bang) end, { force = true, bang = true })
    for name, delta in pairs({ RattleNextHole = 1, RattlePrevHole = -1 }) do
      api.nvim_buf_create_user_command(buf, name, function() holes.jump(M.panel(), delta) end, { force = true })
    end
  end
  api.nvim_buf_create_user_command(buf, 'RattleFocus', function()
    if not M.panel() then open() end
    api.nvim_set_current_win(M.panel().win)
  end, { force = true })
  local cmds = { RattleInfo = function() open() end, RattlePeek = function() ask(nil) end,
    RattlePin = function() pin(M.panel()) end }
  for cmd, fn in pairs(cmds) do api.nvim_buf_create_user_command(buf, cmd, fn, { force = true }) end
end

api.nvim_create_autocmd({ 'CursorMoved', 'CursorMovedI', 'WinEnter', 'BufEnter', 'LspAttach', 'DiagnosticChanged', 'TextChanged', 'InsertLeave' }, {
  group = api.nvim_create_augroup('SidefangInfo', { clear = true }),
  callback = function(event)
    local panel = M.panel()
    if not panel or panel.pinned or event.buf == panel.buf or event.buf ~= api.nvim_get_current_buf() then return end
    local proof = live.proof(panel, event.buf)
    local view = event.event == 'WinEnter'
    local request = panel.request
    if view and not (proof and request and request.buf == event.buf) then return end
    local cursor = view or event.event == 'CursorMoved' or event.event == 'CursorMovedI'
    if proof then
      -- The edit listener owns proof checks. Other events must neither hurry
      -- a typing burst nor start another trial when diagnostics are published.
      if event.event == 'TextChanged' or event.event == 'InsertLeave' or event.event == 'DiagnosticChanged'
        or panel.waiting and panel.follow == event.buf then return end
      if cursor and request and request.serial == panel.serial and request.buf == event.buf
        and request.win == api.nvim_get_current_win()
        and vim.deep_equal(request.cursor, api.nvim_win_get_cursor(0)) then return end
    elseif event.event == 'CursorMovedI' then return end
    -- The server publishes diagnostics before replying. The pending request
    -- already reads them at render time. Reissuing it would hide its origin.
    local pending = panel.pending
    if event.event == 'DiagnosticChanged' and pending and pending.serial == panel.serial
      and pending.buf == event.buf and pending.win == api.nvim_get_current_win()
      and pending.tick == api.nvim_buf_get_changedtick(event.buf)
      and vim.deep_equal(pending.cursor, api.nvim_win_get_cursor(0)) then return end
    -- A proof cursor can reuse a current trial. Source operations also need
    -- a matching function before using the short delay.
    local result = panel.result
    local origin = result and result.origin
    local row = api.nvim_win_get_cursor(0)[1] - 1
    local fast = proof and cursor or event.event == 'CursorMoved' and panel.slowSerial ~= panel.serial
      and not panel.stale and origin and origin.buf == event.buf and origin.tick == api.nvim_buf_get_changedtick(event.buf)
      and result.timeline and result.scope and not result.answer
      and result.scope.start.line <= row and row <= result.scope['end'].line
    panel.serial = panel.serial + 1
    local serial, source = panel.serial, api.nvim_get_current_win()
    if not fast then panel.slowSerial = serial end
    vim.defer_fn(function()
      if panel.serial ~= serial or panel.pinned or M.panel() ~= panel then return end
      if not api.nvim_win_is_valid(source) or api.nvim_win_get_buf(source) ~= event.buf then return end
      ask(panel, source, cursor and 'cursor' or 'enter')
    end, fast and 35 or 120)
  end,
})
api.nvim_create_autocmd({ 'WinResized', 'VimResized' }, {
  group = 'SidefangInfo', callback = function()
    local panel = M.panel()
    if panel and panel.redraw then panel.redraw() end
  end,
})

progress.on_input_change('SidefangInfo', function(affected, event)
  local edit = event.event:match('^TextChanged')
  for _, panel in pairs(panels) do
    local ref = panel.request or panel.input
    local stamp = ref and ref.stamps and ref.stamps[event.buf]
    -- Saves can arrive during a trial. Preserve the request if the same
    -- buffer text was saved, and reschedule any changes made on save.
    local changed = edit or event.event == 'BufWritePost' and not panel.pinned
    local same = changed and stamp and stamp[1] == vim.uri_from_bufnr(event.buf)
      and stamp[2] == api.nvim_buf_get_changedtick(event.buf)
    if not same then
      if panel.request and affected(panel.request) then panel.request = nil end
      if panel.input and not panel.stale and affected(panel.input) and focus.owned(panel) then
        panel.stale = true
        live.bar(panel, 'stale')
        panel.redraw()
      end
      if changed and not panel.pinned and M.panel() == panel then
        local win, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
        if live.proof(panel, buf) and (event.buf == buf or ref and affected(ref)) then
          live.queue(panel, win, buf, function(source)
            if M.panel() == panel then ask(panel, source, 'edit') end
          end)
        end
      end
    end
  end
end)
return M
