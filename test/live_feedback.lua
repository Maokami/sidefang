local api = vim.api
local function run()
  local info = require('sidefang.info')
  local buf, win = api.nvim_get_current_buf(), api.nvim_get_current_win()
  local root = vim.fn.tempname()
  api.nvim_buf_set_name(buf, root .. '/proofs/A.antt')
  vim.cmd('noautocmd setlocal filetype=antt')
  api.nvim_buf_set_lines(buf, 0, -1, true, { '?first', '?other' })
  local peer = api.nvim_create_buf(false, false)
  api.nvim_buf_set_name(peer, root .. '/proofs/B.antt')
  local client = { id = 22, config = { root_dir = root }, offset_encoding = 'utf-16',
    attached_buffers = { [buf] = true, [peer] = true } }
  vim.lsp.get_clients = function(filter) return filter.name == 'rattle_lsp' and { client } or {} end
  info.attach(buf)
  local requests = {}
  function client:request(method, params, receive, target)
    if method == 'proofline/info' then receive(nil, {})
    else
      assert(method == 'proofline/goals' and not target, 'flush all pending buffers for proof checks')
      requests[#requests + 1] = { params = params, receive = receive }
    end
    return true
  end
  local function issue(line, name)
    local excerpt = api.nvim_buf_get_lines(buf, line, line + 1, false)[1]
    local range = { start = { line = line, character = 0 }, ['end'] = { line = line, character = #excerpt } }
    return { uri = vim.uri_from_bufnr(buf), file = 'proofs/A.antt', range = range, excerpt = excerpt,
      diagnostic = { code = 'hole', message = 'this hole needs `' .. name .. '`', range = range } }
  end
  local function finish(i, name)
    local first, other = issue(0, name), issue(1, 'other')
    first.diagnostic.message = first.diagnostic.message .. '\nleft : Left'
    other.diagnostic.message = other.diagnostic.message .. '\nright : Right'
    requests[i].receive(nil, { status = 'no proof verdict', proofState = 'empty',
      goals = {}, timeline = {}, issues = { first, other },
      revision = i, worker = 'ready', detached = false })
  end
  local function event(what, b)
    api.nvim_exec_autocmds(what, { buffer = b or buf, group = 'SidefangInfo' })
  end
  local function change(text, method, b)
    api.nvim_buf_set_lines(b or buf, 0, 1, true, { text })
    event(method or 'TextChangedI', b)
  end
  local function await(n)
    assert(vim.wait(1500, function() return #requests >= n end, 5), 'no request ' .. n)
    assert(#requests == n, #requests)
    return requests[n].params
  end
  local function text()
    return table.concat(api.nvim_buf_get_lines(info.panel().buf, 0, -1, false), '\n')
  end
  local function bar() return vim.wo[info.panel().win].winbar end
  local function unchanged(n)
    vim.wait(540)
    assert(#requests == n, #requests)
  end

  vim.cmd.RattleInfo()
  change('?edit')
  unchanged(0)
  vim.cmd.RattleGoals()
  assert(not await(1).remaining)
  finish(1, 'before')
  change('?typing')
  assert(info.panel().stale and bar():find('editing'), bar())
  for i = 1, 5 do
    change('?edit' .. i, 'TextChangedP')
    event('DiagnosticChanged')
    event('CursorMoved')
    vim.wait(20)
  end
  event('InsertLeave')
  assert(#requests == 1)
  local a = await(2)
  assert(a.remaining and a.live and not a.cachedOnly)
  assert(bar():find('checking'), bar())
  change('?latest')
  finish(2, 'obsolete')
  assert(not text():find('obsolete'), text())
  assert(await(3).live)
  finish(3, 'latest')
  assert(text():find('Hole 1 / 2') and text():find('⊢ latest') and bar():find('2 holes'), text() .. bar())
  assert(not text():find('theorem current'))
  for _, what in ipairs({ 'DiagnosticChanged', 'InsertLeave', 'TextChanged' }) do event(what) end
  unchanged(3)
  assert(not info.panel().stale)
  api.nvim_win_set_cursor(win, { 2, 0 })
  event('CursorMoved')
  assert(await(4).cachedOnly)
  finish(4, 'latest')
  assert(text():find('Hole 2 / 2 · ?other', 1, true) and text():find('⊢ other') < text():find('⊢ latest'), text())
  assert(text():find('right : Right') and not text():find('left : Left'), text())
  local panel = info.panel()
  local context
  for row, line in ipairs(api.nvim_buf_get_lines(panel.buf, 0, -1, false)) do
    if line:find('▾ Context', 1, true) then context = row end
  end
  assert(context, text())
  panel.actions[context]()
  panel.redraw()
  assert(not text():find('right : Right') and text():find('⊢ other'), text())
  unchanged(4)
  change('?newPeer', 'TextChanged', peer)
  assert(await(5).live)
  api.nvim_buf_set_lines(peer, 0, -1, true, { '?unflushed' })
  finish(5, 'oldPeer')
  assert(not text():find('oldPeer'), text())
  event('TextChangedI', peer)
  assert(await(6).live)
  requests[6].receive(nil, { status = 'checker unavailable', goals = {}, revision = 6 })
  assert(bar():find('unavailable') and text():find('checker unavailable'))
  change('?paused')
  vim.cmd.RattlePin()
  unchanged(6)
  assert(info.panel().pinned and bar():find('pinned'))
  change('?stillPaused')
  unchanged(6)
  vim.cmd('RattleGoals!')
  assert(await(7).remaining)
  finish(7, 'resumed')
  change('?cancel')
  vim.cmd.RattleInfo()
  unchanged(7)
  assert(not info.panel())
  vim.g.sidefang_live_feedback = false
  vim.cmd('RattleGoals!')
  finish(8, 'manual')
  change('?manual')
  unchanged(8)
  assert(info.panel().stale)
  event('BufEnter')
  assert(await(9).cachedOnly, 'automatic proof entry started a manual-only check')
  finish(9, 'cached')
  vim.g.sidefang_live_feedback = nil

  change('?save')
  assert(await(10).live)
  event('BufWritePost')
  finish(10, 'saved')
  assert(not info.panel().stale and text():find('⊢ saved'), text())
  event('BufWritePost')
  assert(not info.panel().stale and text():find('⊢ saved'))
  api.nvim_buf_set_lines(buf, 0, 1, true, { '?formatOnSave' })
  event('BufWritePost')
  assert(await(11).live)
  finish(11, 'formatted')
  assert(not info.panel().stale and text():find('⊢ formatted'))

  api.nvim_buf_call(peer, function() vim.cmd('noautocmd setlocal filetype=antt') end)
  info.attach(peer)
  local split = api.nvim_open_win(peer, false, { win = win, split = 'below' })
  local defer, queued = vim.defer_fn
  vim.defer_fn = function(callback, delay)
    if delay == 130 then queued = callback; return { is_closing = function() return true end } end
    return defer(callback, delay)
  end
  change('?split')
  vim.defer_fn = defer
  assert(queued, 'expected a queued live edit')
  api.nvim_set_current_win(split)
  event('BufEnter', peer)
  -- A timer which has fired can already be queued on the main loop.
  queued()
  local switched = await(12)
  assert(switched.textDocument.uri == vim.uri_from_bufnr(peer), 'old timer stole the new split')
  finish(12, 'second split')
  assert(info.panel().source == split)
  local same = api.nvim_open_win(peer, false, { win = split, split = 'below' })
  change('?same', 'TextChangedI', peer)
  api.nvim_set_current_win(same)
  api.nvim_win_set_cursor(same, { 1, 2 })
  event('CursorMoved', peer)
  local moved = await(13)
  assert(moved.live and moved.position.character == 2, 'lost the edit when switching views of one buffer')
  finish(13, 'same buffer')
  assert(info.panel().source == same and not info.panel().stale)

  -- WinEnter can be the only event when both views have the same cursor.
  change('?pending', 'TextChangedI', peer)
  assert(await(14).live)
  api.nvim_win_set_cursor(split, api.nvim_win_get_cursor(same))
  api.nvim_set_current_win(split)
  assert(await(15).cachedOnly, 'a second view should join the pending trial')
  finish(14, 'late')
  finish(15, 'joined')
  assert(info.panel().source == split and not info.panel().stale and text():find('⊢ joined'), text())
  event('CursorMoved', peer)
  unchanged(15)

  vim.cmd.RattleGoals()
  finish(16, 'generated')
  change('proof', 'TextChangedI', peer)
  assert(await(17).live)
  local report = { revision = 17, ownerOrdinal = 3, answer = 'bound', goals = {}, timeline = {},
    status = 'Trial diagnostics\nNo proof verdict', worker = 'ready', issues = { issue(0, 'current') } }
  report.issues[1].diagnostic.code = 'error'
  requests[17].receive(nil, report)
  local restore = await(18)
  assert(restore.cachedOnly and not restore.remaining and restore.revision == 17)
  local generated = { revision = 17, ownerOrdinal = 3, answer = 'bound', timeline = {}, focus = { 'bound' },
    status = 'Compiler trial', reused = true, proofState = 'generated',
    goals = { { name = 'bound', line = 1, claim = 'bound', facts = {}, given = {} } } }
  requests[18].receive(nil, generated)
  assert(not info.panel().result.remaining and info.panel().goals[1].name == 'bound')
  assert(text():find('Generated goals') and text():find('current') and bar():find('1 diagnostic'), text())

  info.panel().folds.details = true
  info.panel().redraw()
  assert(text():find('Generated goal · reused', 1, true) and text():find('Current answer · worker ready', 1, true)
    and text():find('Trial diagnostics\n  No proof verdict', 1, true), text())
  change('rewritten', 'TextChangedI', peer)
  assert(await(19).live)
  report.revision = 19
  requests[19].receive(nil, report)
  assert(await(20).cachedOnly)
  generated.revision, generated.ownerOrdinal = 19, 4
  requests[20].receive(nil, generated)
  assert(info.panel().result.remaining and #info.panel().goals == 0, 'restored another owner')
  vim.cmd.RattleInfo()
  print('Sidefang live edit debounce, peer inputs, scoped feedback and cached cursor follow passed')
end
local ok, err = xpcall(run, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
