-- What the panel may claim, and how it reads at real widths. No compiler here.
local api = vim.api
local function check()
  vim.o.columns, vim.o.lines = 200, 56
  local info = require('sidefang.info')
  local progress = require('sidefang.progress')
  local source, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  local root = vim.fn.tempname()
  api.nvim_buf_set_name(buf, root .. '/src/main.rt')
  vim.cmd('noautocmd setlocal filetype=rattle')
  api.nvim_buf_set_lines(buf, 0, -1, false, vim.fn['repeat']({ 'total += self.children.at(index).sum();' }, 60))
  api.nvim_win_set_cursor(source, { 47, 6 })
  local proofs = vim.uri_from_fname(root .. '/proofs/Nodes.antt')
  local client = { id = 3, offset_encoding = 'utf-16', config = { root_dir = root }, attached_buffers = { [buf] = true } }
  vim.lsp.get_clients = function(filter) return filter.name == 'rattle_lsp' and { client } or {} end
  local notice
  vim.notify = function(text) notice = text end

  local function span(row, first, last)
    return { start = { line = row - 1, character = first }, ['end'] = { line = row - 1, character = last or first } }
  end
  local facts = {}
  for i = 1, 12 do facts[i] = 'fact' .. i .. ' : ' .. ('long ⟦term⟧ '):rep(8) end
  facts[2] = 'sum : { result : ℕ; ensures : { value : verified condition; }; }'
  facts[3] = 'with_this_child : Other'
  facts[4] = 'at-sum-requires : Ambiguous1'
  facts[5] = 'at-sum-requires : Ambiguous2'
  facts[13] = 'requires : specs.sum self.now < 256'
  local function goal(name, claim, line)
    return { name = name, claim = claim, line = line or 47, given = { 'a : ℕ', 'b : ℕ' }, facts = facts, hints = {},
      step = name, observation = { name = name },
      source = { uri = vim.uri_from_bufnr(buf), range = span(47, 0), anchor = { line = 46, character = 6 } },
      proof = { uri = proofs, range = span(70, 2, 20) } }
  end
  local total = '(loop-index.total + sum.result) < (2 ^ 8)'
  local function trial(goals)
    local timeline = {}
    for _, name in ipairs({ 'at-requires', 'sum-requires', 'sum-smaller', 'overflow_add-total' }) do
      timeline[#timeline + 1] = { name = name, line = 47 }
    end
    return { status = 'Compiler trial · line 47 · this trial gives no proof verdict', owner = 'impl Node::sum',
      goals = goals or { goal('at-requires', 'index < length'), goal('sum-requires', 'sum < 256'),
        goal('sum-smaller', 'child ≺ self'), goal('overflow_add-total', total) },
      timeline = timeline, preferred = 'overflow_add-total', driver = 'reused', reused = true, detached = false,
      issues = {}, revision = 7, proofState = 'generated',
      selectedStep = { kind = 'compute', label = 'overflow_add-total', state = 'generated', count = 1, range = span(47, 0, 5) } }
  end
  local reply, summary, verify, checks, method = trial(), nil, nil, 0, {}
  local rows = {
    { label = 'overflow_add-total', hint = 'Show that the sum fits.', kind = 'proof', uri = proofs, range = span(70, 2), current = true },
    { label = 'with_this_child', hint = '', kind = 'helper', uri = proofs, range = span(44, 0) },
  }
  function client:request(name, _, callback)
    method[name] = (method[name] or 0) + 1
    if name == 'proofline/info' then callback(nil, rows)
    elseif name == 'proofline/goals' then callback(nil, vim.deepcopy(reply))
    elseif name == 'proofline/explore' then summary = callback
    elseif name == 'proofline/verify' then checks, verify = checks + 1, callback end
    return true
  end
  info.attach(buf)
  vim.cmd.RattleGoals()
  local p = info.panel()
  local function lines() return api.nvim_buf_get_lines(p.buf, 0, -1, false) end
  local function text() return table.concat(lines(), '\n') end
  local function has(value) return text():find(value, 1, true) ~= nil end
  local function row(value)
    for i, line in ipairs(lines()) do if line:find(value, 1, true) then return i end end
    error('missing ' .. value .. '\n' .. text())
  end
  local function press(key, value)
    api.nvim_set_current_win(p.win)
    if value then api.nvim_win_set_cursor(p.win, { row(value), 0 }) end
    api.nvim_feedkeys(vim.keycode(key), 'x', false)
  end
  local function refresh(next_reply)
    reply, p.key = next_reply, nil
    api.nvim_set_current_win(source)
    vim.cmd.RattleGoals()
  end
  local preview = { summary = { preview = 'omega only (with_this_child known.at-sum-requires, known.requires)',
    projections = { { label = 'known.at-sum-requires' }, { label = 'known.requires' }, { label = 'known.sum.ensures.value' } },
    helpers = { { label = 'with_this_child' } } } }

  -- The reader's place survives a late preview, in the panel and beside it.
  api.nvim_set_current_win(p.win)
  api.nvim_win_set_cursor(p.win, { row('▸ Assumptions'), 0 })
  summary(nil, preview)
  assert(has('by field name') and has('requires : specs.sum') and has('sum : { result : ℕ'), text())
  assert(not has('with_this_child : Other') and not has('Ambiguous') and not has('fact12 :'), text())
  assert(row('Source references') < row('Assumptions (13)') and row('Assumptions (13)') < row('sum : { result'))
  assert(api.nvim_win_get_cursor(p.win)[1] == row('▸ Assumptions'), vim.inspect(api.nvim_win_get_cursor(p.win)) .. text())
  api.nvim_set_current_win(source)
  p.redraw()
  assert(api.nvim_win_get_cursor(p.win)[1] == row('▸ Assumptions'), 'a redraw moved the unfocused panel')

  for _, width in ipairs({ 38, 54, 64, 82 }) do
    api.nvim_win_set_width(p.win, width)
    api.nvim_exec_autocmds('WinResized', {})
    assert(row('▾ overflow_add-total') <= 4 and row('⊢ ' .. total) <= 5, text())
    assert(row('omega only (') <= 8 and row('Linked field') == row('⊢ ') + 1, text())
    assert(text():find('impl Node::sum +main%.rt:47') and text():find('▾ overflow_add%-total +4 / 4 on line 47'), text())
    assert(text():find('▸ at%-requires +1 / 4') and text():find('Linked field +Nodes%.antt:70'), text())
    assert(#lines() <= 28, #lines())
    for i, line in ipairs(lines()) do
      if i ~= row('⊢ ' .. total) then assert(vim.fn.strdisplaywidth(line) <= width, width .. ': ' .. line) end
    end
  end
  assert(has(facts[2]), 'the field preview must retain the compiler text')
  -- A linked field is text that was found. Nothing here says it is solved.
  assert(not text():lower():find('solved') and not text():lower():find('proved') and not has('Crate theorem current'))
  assert(has('Generated goals (4)') and has('Crate · no current check'))
  assert(not has('snapshot 7') and not has('▶ ') and has('v verify crate') and has('E trace'))
  press('<CR>', '▸ Check details')
  assert(has('snapshot 7') and has('reused') and has('step overflow_add-total · column 7'), text())
  press('<CR>', '▸ Related source (2)')
  assert(has('▶ overflow_add-total') and has('HELPER'), text())
  press(']g', '▾ overflow_add-total')
  assert(has('▾ at-requires') and has('⊢ index < length') and has('HELPER'), 'a fold closed on its own')
  local request, links, finish = client.request
  function client:request(name, params, callback)
    if name == 'proofline/info' then links = callback; return true end
    if name == 'proofline/goals' then finish = callback; return true end
    return request(self, name, params, callback)
  end
  refresh(trial())
  links(nil, rows)
  assert(has('Checking line') and has('▾ Related source') and has('HELPER'), text())
  assert(p.links[row('▶ overflow_add-total')].uri == proofs)
  finish(nil, reply)
  client.request = request
  assert(has('HELPER') and has('snapshot 7'), text())
  press('<CR>', '▾ Related source')
  press('<CR>', '▾ Check details')
  assert(not has('snapshot 7') and not has('HELPER'))
  press('<CR>', '▸ at-requires')
  assert(api.nvim_win_get_cursor(p.win)[1] == row('▾ at-requires'), text())
  press('<CR>', '▸ overflow_add-total')
  assert(api.nvim_win_get_cursor(p.win)[1] == row('▾ overflow_add-total'), text())

  -- Ordinary headings do not borrow the groups that light themes draw in red.
  local ns = api.nvim_get_namespaces().SidefangInfo
  for _, mark in ipairs(api.nvim_buf_get_extmarks(p.buf, ns, 0, -1, { details = true })) do
    assert(not vim.tbl_contains({ 'Statement', 'Special', 'DiagnosticError', 'SidefangProblem' }, mark[4].hl_group))
  end
  api.nvim_set_hl(0, 'SidefangClaim', { italic = true })
  api.nvim_exec_autocmds('ColorScheme', {})
  assert(api.nvim_get_hl(0, { name = 'SidefangClaim' }).italic, 'a custom group was replaced')
  vim.cmd('highlight clear')
  api.nvim_exec_autocmds('ColorScheme', {})
  assert(api.nvim_get_hl(0, { name = 'SidefangClaim' }).bold and api.nvim_get_hl(0, { name = 'SidefangLink' }).link)
  assert(not api.nvim_get_hl(0, { name = 'SidefangHeading', link = false }).bg)
  -- The built-in vim scheme leaves Normal's foreground to the terminal.
  vim.cmd.colorscheme('vim')
  assert(not api.nvim_get_hl(0, { name = 'SidefangHeading', link = false }).bg)
  vim.cmd.colorscheme('default')
  assert(api.nvim_get_hl(0, { name = 'SidefangHeading', link = false }).fg ==
    api.nvim_get_hl(0, { name = 'Normal', link = false }).fg)

  -- Each outcome of a crate check reads differently and none outlives its inputs.
  assert(checks == 0, 'drawing asked for a theorem check')
  local popup
  vim.lsp.util.open_floating_preview = function(content) popup = table.concat(content, '\n') end
  local good = { status = 'Crate theorem checked · no executable verdict', verified = true, proofState = 'crate',
    detached = false, revision = 7 }
  local function outcome(answer, expected, direct)
    refresh(trial())
    if direct then
      api.nvim_buf_call(buf, function() progress.verify(buf, client) end)
    else
      press('v')
    end
    assert(has('Checking crate theorem…') and has('this trial') == false, text())
    verify(answer.err, answer.err and nil or answer)
    assert(has(expected), text())
    assert(has('Crate theorem current') == (expected:find('theorem current', 1, true) ~= nil), text())
  end
  for _, direct in ipairs({ false, true }) do
    outcome(good, 'Crate theorem current · under dependency contracts', direct)
    outcome({ status = 'Theorem check failed · error: type mismatch', verified = false, rejected = true,
      proofState = 'failed', detached = false, revision = 7 }, 'Crate · theorem check rejected', direct)
    assert(has('error: type mismatch'), text())
    outcome({ status = 'Error: Docker is not running', verified = false, proofState = 'detached', revision = 7 },
      'Crate · theorem check unavailable', direct)
    assert(has('Docker is not running') and not has('rejected') and not has('detached'), text())
    outcome({ status = 'Theorem check failed · holes', verified = false, rejected = false, proofState = 'failed',
      detached = false, revision = 7 }, 'Crate · theorem check unavailable', direct)
    outcome({ err = { message = 'server exited' } }, direct and 'Crate · no current check'
      or 'Crate · theorem check unavailable', direct)
    outcome({ status = 'checked · detached', verified = true, proofState = 'detached', detached = true, revision = 7 },
      'Crate · detached check only', direct)
    outcome({ status = 'preview', verified = true, proofState = 'preview', detached = false, revision = 7 },
      'Crate · theorem check unavailable', direct)
    outcome({ status = 'Sources changed, retry', stale = true, verified = false, revision = 7 }, 'Stale view', direct)
    assert(p.stale and has('Crate · no current check'), text())
  end
  assert(popup:find('Sources changed', 1, true))

  -- A theorem belongs to its inputs, also in a pinned view of another tab.
  outcome(good, 'Crate theorem current')
  press('<CR>', '▸ Check details')
  assert(has('this trial gives no proof verdict') and has('no executable verdict'), text())
  press('<CR>', '▾ Check details')
  press('p')
  assert(vim.wo[p.win].winbar:find('pinned') and has('p resume'))
  api.nvim_set_current_win(source)
  vim.cmd('tab split')
  assert(progress.observe(client, { revision = 8 }))
  vim.cmd.tabclose()
  assert(p.pinned and has('Stale view') and not has('Crate theorem current') and has('⊢ ' .. total), text())
  assert(not has('v verify crate') and not has('E trace'), text())
  press('<CR>', '⊢ ')
  assert(notice:find('stale view'), notice)
  press('p')
  reply = trial()
  reply.revision = 8
  refresh(reply)
  assert(not has('Stale view') and has('Crate · no current check'))
  press('v')
  verify(nil, vim.tbl_extend('force', good, { revision = 8 }))
  assert(has('Crate theorem current'))
  local other = api.nvim_create_buf(true, false)
  vim.bo[other].filetype = 'text'
  api.nvim_buf_set_name(other, root .. '/BUILD')
  api.nvim_exec_autocmds('TextChanged', { buffer = other })
  assert(has('Stale view') and not has('Crate theorem current'), text())

  -- Limits lead and stay out of the folds.
  local limited = trial({ goal('overflow_add-total', total), goal('floating', 'x < y', 0) })
  limited.revision, limited.detached, limited.driver, limited.unlocated = 8, true, 'failed', 1
  limited.goals[1].proof, limited.goals[1].step, limited.goals[1].source.anchor = nil, nil, nil
  limited.goals[2].proof, limited.goals[2].source, limited.goals[2].observation = nil, nil, nil
  refresh(limited)
  assert(has('Detached snapshot') and has('Typed check failed') and has('1 without a source line'), text())
  assert(row('Detached snapshot') < row('⊢ ') and has('No unique linked field') and has('main.rt:47 · line only'), text())
  assert(text():find('▸ floating +no line') and not has('Linked field') and not has('D deps'), text())
  local shared = trial({ goal('at-requires', 'index < length') })
  shared.selectedStep.count, shared.revision = 0, 8
  refresh(shared)
  assert(has('No goal matched overflow_add-total') and has('▸ at-requires') and not has('⊢ '), text())

  -- A hole appears only as reported, with its own goal and never on a goal
  -- that merely shares its line or name.
  local function hole(line, first, claim)
    return { file = 'proofs/Nodes.antt', uri = proofs, range = span(line, first, first + 5), excerpt = '',
      diagnostic = { code = 'hole', message = 'this hole needs `' .. claim .. '`\nknown : Facts' } }
  end
  local remaining = trial({ goal('sum-requires', 'sum < 256') })
  remaining.revision, remaining.proofState, remaining.selectedStep = 8, 'remaining', nil
  remaining.issues = { hole(70, 40, 'left < 256'), hole(70, 60, 'right < 256') }
  reply = remaining
  api.nvim_set_current_win(source)
  vim.cmd('RattleGoals!')
  assert(has('Remaining goals (1)') and text():find('Hole +proofs/Nodes%.antt:70'), text())
  assert(row('⊢ left < 256') < row('⊢ right < 256') and row('⊢ right < 256') < row('▾ sum-requires'), text())
  assert(not has('known : Facts'))
  press('<CR>', '▸ Context (1)')
  assert(select(2, text():gsub('known : Facts', '')) == 1, text())
  remaining.goals = {}
  refresh(remaining)
  vim.cmd('RattleGoals!')
  assert(has('⊢ left < 256') and has('▸ Related source (2)') and not has('▶ '), text())
  local answer = trial({ goal('overflow_add-total', total) })
  answer.answer, answer.revision = 'overflow_add-total', 8
  refresh(answer)
  assert(has('4 / 4 on line 47') and has('Generated goals') and not has('Generated goals ('), text())
  assert(has('Enter fold/jump'))
  assert(vim.wo[p.win].fillchars:find('eob: ', 1, true) and not vim.go.fillchars:find('eob: ', 1, true)
    and not vim.wo[source].fillchars:find('eob: ', 1, true))
  local nothing = trial({})
  nothing.revision, nothing.proofState, nothing.selectedStep = 8, 'empty', nil
  nothing.status = 'No goals reported · line 47 · this trial gives no proof verdict'
  reply = nothing
  api.nvim_set_current_win(source)
  vim.cmd('RattleGoals!')
  assert(has('No goals reported · line 47') and has('Crate · no current check') and has('▶ overflow_add-total'), text())
  assert(not has('no holes') and not has('Hole'))

  -- Without a trial the inferred links remain the view, below the reason.
  reply = { status = 'Error: Run tools/install-goals.sh', goals = {}, revision = 8 }
  api.nvim_set_current_win(source)
  vim.cmd.RattleGoals()
  assert(row('install-goals.sh') < row('▶ overflow_add-total') and has('HELPER'), text())
  local diagnostics = api.nvim_create_namespace('infoview-test')
  vim.diagnostic.set(diagnostics, buf, { { lnum = 46, col = 0, message = 'borrow check failed', source = 'Rattle' } })
  reply = trial()
  reply.revision = 8
  vim.cmd.RattleGoals()
  assert(row('borrow check failed') < row('▾ overflow_add-total') and has('▸ Related source'), text())
  vim.diagnostic.reset(diagnostics)

  -- Requests from other buffers neither erase nor borrow the crate's evidence.
  local function named(path)
    local other_buf = api.nvim_create_buf(true, false)
    api.nvim_buf_set_name(other_buf, root .. path)
    client.attached_buffers[other_buf] = true
    return other_buf
  end
  local helper = named('/src/helper.rt')
  local eight = vim.tbl_extend('force', good, { revision = 8 })
  local broken = { status = 'rejected', verified = false, rejected = true, proofState = 'failed', detached = false, revision = 8 }
  local offline = { status = 'Error: offline', verified = false, proofState = 'detached', revision = 8 }
  local function state() return (progress.crate(client, 8) or {}).state end
  vim.cmd.RattleGoals()
  progress.verify(buf, client)
  verify(nil, eight)
  progress.verify(helper, client)
  assert(state() == 'verified' and has('Crate theorem current'), text())
  verify(nil, { verified = false, status = 'Run :RattleVerify from src/main.rt or src/lib.rt' })
  assert(state() == 'verified' and has('Crate theorem current'), text())
  local library = named('/src/lib.rt')
  for _, order in ipairs({ { 1, 2 }, { 2, 1 } }) do
    for _, case in ipairs({ { eight, offline, 'verified' }, { offline, eight, 'verified' },
      { eight, broken, 'rejected' }, { broken, eight, 'verified' } }) do
      local replies = {}
      progress.verify(buf, client)
      replies[1] = verify
      progress.verify(library, client)
      replies[2] = verify
      replies[order[1]](nil, case[order[1]])
      assert(state() == 'checking')
      replies[order[2]](nil, case[order[2]])
      assert(state() == case[3], vim.inspect({ order, case, state() }))
      local signs = 0
      for _, entry in ipairs({ buf, library }) do
        for _, mark in ipairs(api.nvim_buf_get_extmarks(entry, api.nvim_create_namespace('sidefang.theorem'), 0, -1, { details = true })) do
          assert(mark[4].sign_hl_group == 'SidefangTheorem')
          signs = signs + 1
        end
      end
      assert((signs > 0) == (case[3] == 'verified'), 'the gutter and the panel disagree')
    end
  end
  -- A withdrawn theorem stays withdrawn when the later check cannot rerun.
  for _, step in ipairs({ { buf, eight, 'verified' }, { library, broken, 'rejected' }, { library, offline, 'unavailable' } }) do
    progress.verify(step[1], client)
    verify(nil, step[2])
    assert(state() == step[3], state())
  end
  assert(not has('Crate theorem current') and has('Crate · theorem check unavailable'), text())
  api.nvim_buf_delete(library, { force = true })
  client.attached_buffers[library] = nil

  -- A delayed response must not invalidate the newer trial that already arrived.
  progress.verify(buf, client)
  local newer = trial()
  newer.revision = 9
  refresh(newer)
  verify(nil, { stale = true, revision = 9, verified = false })
  assert(not p.stale and not has('Checking crate theorem') and has('⊢ ' .. total), text())

  -- Even a successful old reply without a stale flag must not present a verdict.
  progress.verify(buf, client)
  local newest = trial()
  newest.revision = 10
  refresh(newest)
  verify(nil, vim.tbl_extend('force', good, { revision = 9 }))
  assert(not has('Checking crate theorem') and has('Crate · no current check'), text())
  assert(popup:find('Sources changed') and not popup:find('Crate theorem checked'), popup)

  -- A buffer reload may advance changedtick without firing TextChanged.
  progress.verify(buf, client)
  local prior = verify
  progress.verify(buf, client)
  prior(nil, eight)
  assert(has('Checking crate theorem'), text())
  api.nvim_buf_set_lines(buf, 0, 1, false, { '' })
  verify(nil, eight)
  assert(not progress.crate(client, 10) and not has('Checking crate theorem'), text())
  assert(#api.nvim_buf_get_extmarks(buf, api.nvim_create_namespace('sidefang.theorem'), 0, -1, {}) == 0)

  -- The entry point is closed: the key is not offered and pressing it explains.
  client.attached_buffers = {}
  vim.cmd.RattleGoals()
  assert(not has('v verify crate') and has('? help'))
  local before = checks
  press('v')
  assert(checks == before and notice:find('open src/main.rt'), notice)
  print('Infoview order, widths, folds, holes, limits and crate evidence passed')
end
local ok, err = xpcall(check, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
