local api = vim.api
local dir = vim.fn.tempname()
local path = dir .. '/proposals.json'
local proof = dir .. '/proofs/Lib.antt'
local first = 'field = λ 🐍. ?goal;'
local term = 'omega only (\n  fact, α)'
local proposals = { { id = 'direct', term = 'fact' }, { id = 'arithmetic', term = term } }
local original, select, notify = vim.lsp.get_clients, vim.ui.select, vim.notify

local function check()
  vim.fn.mkdir(dir .. '/proofs', 'p')
  vim.fn.writefile({ first }, proof)
  vim.cmd('noautocmd edit ' .. vim.fn.fnameescape(proof))
  vim.cmd('noautocmd setlocal filetype=antt')
  local source, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  local peer = api.nvim_create_buf(true, false)
  api.nvim_buf_set_name(peer, dir .. '/proofs/Peer.antt')
  local client = { id = 90, offset_encoding = 'utf-16', attached_buffers = { [buf] = true, [peer] = true } }
  local start = first:find('?', 1, true) - 1
  local pos = vim.str_utfindex(first, 'utf-16', start)
  local range = { start = { line = 0, character = pos }, ['end'] = { line = 0, character = pos + 5 } }
  local requests, cancelled, notice, confirm = {}, {}, nil, nil
  function client:request(method, params, done, target)
    if method == 'sidefang/review' or method == 'proofline/goals' then
      table.insert(requests, { method = method, params = params, done = done })
      return true, #requests
    end
    assert(method == 'proofline/try' and target == nil and params.review == true)
    assert(params.position.character == pos and params.textDocument.uri == vim.uri_from_bufnr(buf))
    table.insert(requests, { params = params, done = done })
    return true, #requests
  end
  function client:cancel_request(id) cancelled[id] = true end
  vim.lsp.get_clients = function(opts)
    if opts.name == 'antt' then return {} end
    return { client }
  end
  vim.notify = function(msg) notice = msg end
  vim.ui.select = function(options, opts, done)
    assert(vim.deep_equal(options, { 'Cancel', 'Check and apply' }) and opts.prompt:find('arithmetic'))
    confirm = done
  end
  require('sidefang.info').attach(buf)
  require('sidefang.keys').attach(buf)
  assert(vim.fn.maparg((vim.g.maplocalleader or '\\') .. 'U', 'n'):find('RattleReview'))
  local function keys(sequence) api.nvim_feedkeys(sequence, 'x', false) end
  local function run(file)
    assert(api.nvim_get_current_win() == source)
    api.nvim_win_set_cursor(source, { 1, start })
    notice, confirm = nil, nil
    vim.cmd('RattleReview ' .. vim.fn.fnameescape(file or path))
  end
  local function contains(text)
    local panel = table.concat(api.nvim_buf_get_lines(0, 0, -1, true), '\n')
    assert(panel:find(text, 1, true), panel)
  end
  local function unchanged()
    assert(api.nvim_get_current_win() == source)
    assert(api.nvim_get_current_line() == first and not vim.bo[buf].modified)
  end
  local function response(outcome, apply)
    local pass = outcome == 'passed'
    return {
      review = { schema = 'sidefang.review.v1', selected = { id = requests[#requests].params.proposal, term = 'digest' },
        scope = { revision = 7, hole = '?goal', range = range, owner = 'run', field = 'returns' },
        elapsedMs = 23, binding = { 'known : Facts' }, outcome = outcome,
        expected = { sources = 'source-revision', toolchain = 'checker-digest', crate = 'example' } },
      status = 'Temporary proof candidate', claim = 'x < 256', range = range,
      original = '?goal', revision = 7, detached = false, proofState = 'preview',
      passed = pass, outcome = outcome,
      evidence = outcome == 'rejected' and { kind = 'atCandidate',
        issues = { { diagnostic = { message = 'wrong type' } } } } or nil,
      edit = apply and { range = range, newText = term } or nil,
    }
  end
  for _, bad in ipairs({ '[]', '[null]', '{', '[{"id":"x","term":"t","passed":true}]',
    '[{"id":"x","term":"' .. string.char(255) .. '"}]', '[{"id":"x","term":""}]',
    vim.json.encode({ proposals[1], proposals[1] }), string.rep(' ', 256 * 1024 + 1) }) do
    vim.fn.writefile({ bad }, path)
    run()
    assert(notice and notice:find('JSON') and #requests == 0)
    unchanged()
  end
  vim.fn.writefile({ vim.json.encode(proposals) }, path)
  assert(vim.uv.fs_symlink(path, path .. '.link'))
  run(path .. '.link')
  assert(#requests == 0)
  local function begin()
    local n = #requests
    run()
    assert(#requests == n + 1 and vim.bo.filetype == 'sidefang-review' and not vim.bo.modifiable, notice)
    local params = requests[#requests].params
    assert(params.term == 'fact' and params.apply == false and not params.revision)
    contains('Checking')
    return requests[#requests].done
  end
  local function second()
    local n = #requests
    begin()(nil, response('rejected'))
    assert(#requests == n + 2)
    local params = requests[#requests].params
    assert(params.term == term and params.apply == false and params.revision == 7)
    contains('Rejected here')
    contains('wrong type')
    return requests[#requests].done
  end
  local function apply()
    second()(nil, response('passed'))
    contains('⊢ x < 256')
    contains('Saved verification · not checked')
    contains('Temporary pass')
    keys('a')
    assert(not confirm)
    keys('j')
    contains('- ?goal\n+ omega only (\n+   fact, α)')
    local n = #requests
    keys('a')
    confirm('Cancel')
    assert(#requests == n)
    keys('a')
    confirm('Check and apply')
    local params = requests[#requests].params
    assert(#requests == n + 1 and params.apply and params.revision == 7 and params.term == term)
    assert(not vim.bo[buf].modified)
    return requests[#requests].done
  end

  local observe = begin()
  local unfinished = response('inconclusive')
  unfinished.application = { kind = 'goals', before = { { claim = 'x < 256' } },
    after = { { name = 'rest', claim = 'n < 10' } } }
  observe(nil, unfinished)
  contains('Selected hole · ?goal')
  contains('Local checker · Unfinished term')
  contains('After ?rest · n < 10')
  requests[#requests].done(nil, response('passed'))
  keys('a')
  assert(not confirm and not vim.bo[buf].modified)
  keys('j')
  assert(not table.concat(api.nvim_buf_get_lines(0, 0, -1, true), '\n'):find('After ?rest', 1, true))
  contains('run · returns')
  contains('known : Facts')
  keys('g')
  assert(requests[#requests].params.revision == 7)
  requests[#requests].done(nil, { revision = 7, proofState = 'generated', detached = false,
    goals = { { name = 'returns', claim = 'x = y', proof = { uri = vim.uri_from_bufnr(buf) },
      given = {}, facts = { 'h : x = y' } } } })
  contains('Enclosing answer · returns')
  contains('Fact · h : x = y')
  keys('q')
  unchanged()
  observe = begin()
  local fit = response('inconclusive')
  fit.application = { kind = 'fits', after = { { claim = 'not observed' } } }
  observe(nil, fit)
  requests[#requests].done(nil, response('passed'))
  contains('Local checker · Fits selected hole only')
  assert(not table.concat(api.nvim_buf_get_lines(0, 0, -1, true), '\n'):find('not observed', 1, true))
  keys('a')
  assert(not confirm and not vim.bo[buf].modified)
  keys('q')
  unchanged()
  local edited = begin()
  vim.fn.writefile({ '[]' }, path)
  edited(nil, response('passed'))
  unchanged()
  assert(notice:find('RattleReview'))
  vim.fn.writefile({ vim.json.encode(proposals) }, path)
  local other = response('inconclusive')
  other.status = 'Only other holes reported'
  other.evidence = { kind = 'otherHoles', issues = { { diagnostic = { message = 'unrelated' } } } }
  begin()(nil, other)
  contains(other.status)
  requests[#requests].done(nil, response('passed'))
  keys('j')
  vim.fn.writefile({ '[]' }, path)
  keys('a')
  unchanged()
  assert(not confirm and notice:find('RattleReview'))
  vim.fn.writefile({ vim.json.encode(proposals) }, path)
  local late = begin()
  keys('q')
  assert(cancelled[#requests])
  late(nil, response('passed', true))
  unchanged()
  begin()(nil, response('passed', true))
  unchanged()
  local changed = response('passed')
  changed.revision = 8
  second()(nil, changed)
  unchanged()
  local moved = apply()
  vim.fn.writefile({ '[]' }, path)
  moved(nil, response('passed', true))
  unchanged()
  vim.fn.writefile({ vim.json.encode(proposals) }, path)
  local external = apply()
  vim.fn.writefile({ 'external answer' }, proof)
  external(nil, response('passed', true))
  unchanged()
  assert(vim.fn.readfile(proof)[1] == 'external answer')
  vim.fn.writefile({ first }, proof)
  vim.cmd('noautocmd edit!')
  local peerReply = apply()
  api.nvim_buf_set_lines(peer, 0, -1, true, { 'new input' })
  peerReply(nil, response('passed', true))
  unchanged()
  local obsolete = apply()
  api.nvim_win_set_cursor(source, { 1, start + 1 })
  obsolete(nil, response('passed', true))
  unchanged()
  local interrupt = apply()
  keys('q')
  assert(cancelled[#requests])
  interrupt(nil, response('passed', true))
  unchanged()
  local detached = begin()
  api.nvim_exec_autocmds('LspDetach', { buffer = buf, data = { client_id = client.id } })
  assert(vim.wait(500, function() return api.nvim_get_current_win() == source end))
  assert(cancelled[#requests])
  detached(nil, response('passed'))
  unchanged()
  local errorReply = begin()
  errorReply(nil, { status = 'Run :RattleGoals!' })
  assert(notice:find('RattleGoals!'))
  unchanged()
  for _, mutate in ipairs({
    function(r) r.stale = true end,
    function(r) r.detached = true end,
    function(r) r.outcome = 'inconclusive' end,
    function(r) r.revision = 1 end,
    function(r) r.edit = nil end,
    function(r) r.review.expected.crate = 'other' end,
    function(r) r.review.selected.id = 'other' end,
    function(r) r.review.scope.owner = 'other' end,
    function(r) r.edit.newText = 'different' end,
    function(r) r.edit.range = { start = range.start, ['end'] = range.start } end,
    function(r) r.original = '?bad' end,
    function() vim.bo[buf].readonly = true end,
  }) do
    local done, reply = apply(), response('passed', true)
    mutate(reply)
    done(nil, reply)
    vim.bo[buf].readonly = false
    unchanged()
  end
  local applied = apply()
  local panel = api.nvim_get_current_win()
  applied(nil, response('passed', true))
  assert(api.nvim_get_current_win() == source)
  assert(notice:find('save and verify'))
  assert(table.concat(api.nvim_buf_get_lines(buf, 0, -1, true), '\n') == first:gsub('%?goal', term))
  assert(vim.bo[buf].modified and vim.fn.readfile(proof)[1] == first)
  api.nvim_set_current_win(panel)
  contains('Unsaved')
  local count = #requests
  keys('v')
  assert(#requests == count)
  api.nvim_set_current_win(source)
  vim.cmd.write()
  api.nvim_set_current_win(panel)
  contains('Unsaved')
  keys('r')
  assert(#requests == count)
  keys('v')
  assert(#requests == count and notice:find('save'))
  api.nvim_buf_call(peer, function() vim.cmd.write() end)
  contains('Saved · press v')
  keys('v')
  local req = requests[#requests]
  assert(req.params.action == 'verify')
  local result = { status = 'verified', verified = true, proofState = 'crate', scope = 'crate',
    dependencies = 'contracts', receipt = req.params.expected, replayed = false }
  req.done(nil, { schema = 'sidefang.review.v1', verified = true, result = result })
  contains('Verified · saved crate')
  for _, head in ipairs({ 'other', vim.NIL }) do
    local input = vim.ui.input
    vim.ui.input = function(_, cb) cb(dir .. '/base') end
    keys('b')
    vim.ui.input = input
    requests[#requests].done(nil, { schema = 'sidefang.review.v1', head = head, toolchain = 'checker-digest' })
    contains('no current verdict')
    keys('v')
    requests[#requests].done(nil, { schema = 'sidefang.review.v1', verified = true, result = result })
    contains('Verified · saved crate')
  end
  keys('r')
  req = requests[#requests]
  assert(req.params.action == 'replay' and req.params.previous == result)
  local wrong = vim.deepcopy(result)
  wrong.replayed, wrong.receipt.crate = true, 'other'
  req.done(nil, { schema = 'sidefang.review.v1', verified = true, result = wrong })
  assert(api.nvim_get_current_win() == source and notice:find('refresh'))
  print('Sidefang proposal review, cancellation, stale refusal and fresh check-and-apply passed')
end

local ok, err = xpcall(check, debug.traceback)
vim.lsp.get_clients, vim.ui.select, vim.notify = original, select, notify
vim.fn.delete(dir, 'rf')
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
