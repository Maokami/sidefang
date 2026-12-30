local api = vim.api
local get_clients = vim.lsp.get_clients
local floating_preview = vim.lsp.util.open_floating_preview

local function check()
  local try = require('sidefang.try')
  local buf = api.nvim_get_current_buf()
  api.nvim_buf_set_name(buf, vim.fn.tempname() .. '.antt')
  api.nvim_buf_set_lines(buf, 0, -1, false, { '?goal' })
  local replies, previews = {}, {}
  local function server(id)
    local client = { id = id, offset_encoding = 'utf-16' }
    function client:request(method, params, reply, target)
      assert(method == 'proofline/try' and target == nil)
      assert(params.textDocument.uri == vim.uri_from_bufnr(buf) and params.apply == true)
      table.insert(replies, function()
        local range = { start = { line = 0, character = 0 }, ['end'] = { line = 0, character = 5 } }
        reply(nil, {
          status = 'Temporary check', proofState = 'preview', detached = false, passed = true,
          range = range, original = '?goal', revision = 1, edit = { newText = params.term, range = range },
        })
      end)
      return true
    end
    return client
  end
  local client = server(1)
  vim.lsp.get_clients = function(opts)
    if opts.bufnr == buf and (not opts.id or opts.id == client.id) then return { client } end
    return {}
  end
  vim.lsp.util.open_floating_preview = function(lines) table.insert(previews, lines) end
  vim.notify = function() end
  local function attempt(term, count)
    try.run(buf, { args = term, bang = true })
    assert(#replies == count, term)
  end
  local function detach(id)
    api.nvim_exec_autocmds('LspDetach', { buffer = buf, data = { client_id = id } })
  end

  attempt('renamed', 1)
  api.nvim_buf_set_name(buf, vim.fn.tempname() .. '.antt')
  replies[1]()
  assert(api.nvim_get_current_line() == '?goal' and #previews == 0)

  attempt('disconnected', 2)
  detach(99)
  attempt('duplicate', 2)
  detach(1)
  client = server(2)
  attempt('retry', 3)
  replies[2]()
  assert(api.nvim_get_current_line() == '?goal' and #previews == 0)
  attempt('still checking', 3)
  replies[3]()
  assert(api.nvim_get_current_line() == 'retry' and #previews == 1)

  api.nvim_buf_set_lines(buf, 0, -1, false, { '?goal' })
  attempt('read-only', 4)
  vim.bo[buf].readonly = true
  replies[4]()
  assert(#previews == 2 and previews[2][2]:find('read%-only') and api.nvim_get_current_line() == '?goal')
  vim.bo[buf].readonly = false
  attempt('wiped', 5)
  api.nvim_buf_delete(buf, { force = true })
  replies[5]()
  assert(#previews == 2)
  print('Sidefang candidate rename, detach, retry and stale replies passed')
end

local function compare()
  local try = require('sidefang.try')
  local buf, peer = api.nvim_create_buf(true, false), api.nvim_create_buf(false, true)
  api.nvim_set_current_buf(buf)
  api.nvim_buf_set_name(buf, vim.fn.tempname() .. '.antt')
  local line = '🐍 ?α ?β'
  api.nvim_buf_set_lines(buf, 0, -1, false, { line })
  local function cursor(col)
    api.nvim_win_set_cursor(0, { 1, vim.str_byteindex(line, 'utf-16', col) })
  end
  local client = { id = 12, offset_encoding = 'utf-16', attached_buffers = { [buf] = true, [peer] = true } }
  vim.lsp.get_clients = function() return { client } end
  local pending, explicit, issued
  function client:request(method, params, reply)
    assert(method == 'proofline/try' and not pending)
    pending, explicit, issued = reply, params.apply, params
    return true
  end
  local revision, col = 4, 3
  local function prompt(bang, expected)
    local input, submit = vim.ui.input
    vim.ui.input = function(options, done)
      assert(options.default == expected, vim.inspect(options))
      submit = done
    end
    try.run(buf, { args = '', bang = bang })
    vim.ui.input = input
    assert(submit and not pending, 'showing a term must never start a check')
    return submit
  end
  local function start(term, outcome, bang, previous)
    if previous then
      prompt(bang, previous)(term)
      assert(pending and issued.term == term and issued.revision == revision)
    else
      try.run(buf, { args = term, bang = bang })
    end
    assert(explicit == (bang == true))
    local range = { start = { line = 0, character = col }, ['end'] = { line = 0, character = col + 2 } }
    local result = {
      status = 'Temporary proof candidate · observed', proofState = 'preview', detached = false,
      range = range, claim = 'x < 10', original = col == 3 and '?α' or '?β', revision = revision,
    }
    if outcome == 'pass' then
      result.passed = true
      if bang then result.edit = { range = range, newText = term } end
    else result.evidence = { kind = outcome } end
    return result
  end
  local function finish(result)
    local before = vim.b[buf].lsp_floating_preview
    assert(pending)(nil, result)
    pending = nil
    local win = vim.b[buf].lsp_floating_preview
    if win == before then return end
    local popup = api.nvim_win_get_buf(win)
    local marks = api.nvim_buf_get_extmarks(popup, api.nvim_create_namespace('sidefang.candidate'), 0, -1, {})
    assert(#marks == 2)
    return table.concat(api.nvim_buf_get_lines(popup, 0, -1, false), '\n')
  end
  local function fresh(term)
    assert(not finish(start(term, 'inconclusive')):find('Earlier attempts'))
  end
  cursor(col)
  start('cancelled', 'pass', true)
  pending({ code = -32800, message = 'Request cancelled' }, nil)
  pending = nil
  assert(api.nvim_get_current_line() == line and not vim.b[buf].lsp_floating_preview)
  local first = finish(start('oldest', 'atCandidate', true))
  assert(first:find('⊢ x < 10', 1, true) and first:find('revision 4', 1, true))
  assert(first:find('Buffer unchanged') and not first:find('Earlier attempts'))
  cursor(col + 1)
  local second = finish(start('next', 'otherHoles', true))
  assert(second:find('Diagnostic here · oldest'))
  local third = finish(start('later', 'inconclusive', true))
  assert(third:find('Only other holes reported · next'))
  local fourth = finish(start('ω 🐍', 'pass'))
  assert(fourth:find('Preview only') and fourth:find('- ?α\n+ ω 🐍', 1, true))
  assert(fourth:find('Inconclusive · later') < fourth:find('Diagnostic here · oldest'))
  local fifth = finish(start('retry', 'atCandidate', true))
  assert(fifth:find('Temporary check passed · ω 🐍') and not fifth:find('oldest'))
  assert(api.nvim_get_current_line() == line)

  col = 6
  cursor(col)
  prompt(true, nil)(nil)
  fresh('other hole')
  revision = revision + 1
  fresh('other revision')
  api.nvim_buf_set_lines(buf, 0, -1, false, { line })
  cursor(col)
  prompt(false, nil)(nil)
  fresh('changed tick')
  api.nvim_buf_set_name(buf, vim.fn.tempname() .. '.antt')
  fresh('renamed')
  api.nvim_exec_autocmds('LspDetach', { buffer = buf, data = { client_id = client.id } })
  fresh('reattached')

  local large = string.rep('🐍', 120)
  assert(finish(start(large, 'pass')):find('+ ' .. large, 1, true))
  local clipped = finish(start('short', 'inconclusive', false, large))
  assert(clipped:find('…') and not clipped:find(large, 1, true))
  local submit = prompt(true, 'short')
  api.nvim_buf_set_lines(peer, 0, -1, false, { 'edit while prompt is open' })
  submit('short')
  assert(not pending and api.nvim_get_current_line() == line)
  prompt(true, nil)(nil)
  local moved = start('cursor changed', 'pass', true)
  cursor(col + 1)
  assert(not finish(moved))
  cursor(col)
  local changed = start('stale', 'pass', true)
  api.nvim_buf_set_lines(peer, 0, -1, false, { 'pending change' })
  assert(not finish(changed))
  local mismatch = start('wrong hole', 'pass', true)
  mismatch.original = '?α'
  assert(not finish(mismatch))
  local incomplete = start('missing original', 'pass', true)
  incomplete.original = nil
  assert(not finish(incomplete))
  local wrong = start('wrong edit', 'pass', true)
  wrong.edit.newText = 'different term'
  assert(not finish(wrong))
  local invalidated = start('obsolete', 'pass', true)
  invalidated.proofState = 'invalidated'
  assert(not finish(invalidated) and api.nvim_get_current_line() == line)

  local unsolicited = start('unexpected edit', 'pass')
  unsolicited.edit = { newText = 'unexpected edit', range = unsolicited.range }
  assert(not finish(unsolicited) and api.nvim_get_current_line() == line)
  local missing = start('missing success', 'pass', true)
  missing.passed = nil
  assert(not finish(missing) and api.nvim_get_current_line() == line)
  local withheld = start('declined', 'pass', true)
  withheld.edit = nil
  assert(finish(withheld):find('not authorized') and api.nvim_get_current_line() == line)

  revision = revision + 1
  local detached = start('orphan', 'pass', true)
  detached.detached = true
  assert(finish(detached):find('attached crate required') and api.nvim_get_current_line() == line)
  local unknown = start('unknown', 'pass', true)
  unknown.detached = nil
  assert(finish(unknown):find('attached crate required') and api.nvim_get_current_line() == line)
  local isolated = start('no edit', 'pass', true)
  isolated.detached, isolated.edit = true, nil
  local history = finish(isolated)
  assert(history:find('Detached preview · orphan') and history:find('Inconclusive · unknown'))
  assert(not history:find('Temporary check passed') and api.nvim_get_current_line() == line)
  local invalid = start('bad revision', 'pass', true)
  invalid.revision = -1
  assert(not finish(invalid) and api.nvim_get_current_line() == line)
  for _, field in ipairs({ 'range', 'revision', 'proofState' }) do
    local missing = start(field, 'pass', true)
    missing[field] = nil
    assert(not finish(missing) and api.nvim_get_current_line() == line)
  end
  -- Separate undo blocks, as when invoking the command from normal mode.
  finish(start('preview', 'pass'))
  local stale = start('preview', 'pass', true, 'preview')
  stale.revision = revision + 1
  assert(not finish(stale) and api.nvim_get_current_line() == line)
  finish(start('ω 🐍', 'pass'))
  vim.bo[buf].undolevels = vim.bo[buf].undolevels
  local applied = finish(start('ω 🐍', 'pass', true, 'ω 🐍'))
  assert(applied:find('Applied in this buffer · unsaved') and applied:find('- ?β\n+ ω 🐍', 1, true))
  assert(api.nvim_get_current_line() == '🐍 ?α ω 🐍')
  assert(vim.bo[buf].modified and vim.fn.filereadable(api.nvim_buf_get_name(buf)) == 0)
  vim.cmd('silent undo')
  assert(api.nvim_get_current_line() == line)
  cursor(col)
  fresh('after undo')
  print('Sidefang candidate diff, bounded same-hole comparisons and fresh application passed')
end

local function suggestions()
  local buf = api.nvim_create_buf(true, false)
  api.nvim_set_current_buf(buf)
  api.nvim_buf_set_name(buf, vim.fn.tempname() .. '.antt')
  api.nvim_buf_set_lines(buf, 0, -1, false, { '?goal' })
  local peer = api.nvim_create_buf(false, true)
  local client = { id = 24, offset_encoding = 'utf-16', attached_buffers = { [buf] = true, [peer] = true } }
  vim.lsp.get_clients = function() return { client } end
  local select, input = vim.ui.select, vim.ui.input
  local issued, send
  function client:request(method, params, reply)
    if method == 'proofline/suggestions' then
      reply(nil, { revision = 7, items = { {
        label = 'empty', application = 'empty h.items _', detail = 'Source', missing = 1,
        arithmeticTrial = 'empty h.items omega',
      }, {
        label = 'collect', application = 'collect h.key _', missing = 1,
        signature = '(key : Key) → left ≡ right → A', detail = 'Full source detail',
        uri = vim.uri_from_bufnr(buf), range = { start = { line = 13 } },
        arguments = {
          { index = 1, name = 'key', value = 'h.key', reason = 'goal projection' },
          { index = 2, value = '_', reason = 'no match' },
        },
        compositionTrial = 'collect h.key (ap f h.eq)',
      }, {
        label = 'other', application = 'other _', missing = 1,
        signature = 'A → B', detail = 'Other helper', uri = vim.uri_from_bufnr(buf), range = { start = { line = 5 } },
        arguments = { { index = 1, value = '_', reason = 'ambiguous' } },
      } } })
    else
      assert(method == 'proofline/try')
      issued = params
      reply(nil, nil)
    end
    return true
  end
  local selected = 2
  vim.ui.select = function(items, options, choose)
    assert(#items == 5 and options.format_item(items[1]):find('fill 1', 1, true))
    assert(options.format_item(items[2]):find('arithmetic trial', 1, true))
    local plain = options.format_item(items[3])
    assert(plain:find('collect h.key _', 1, true) and plain:find('arg 1 (key)', 1, true))
    assert(plain:find('goal projection', 1, true) and plain:find('arg 2', 1, true) and plain:find('no match', 1, true))
    assert(plain:find('Source line 14', 1, true) and plain:find('left ≡ right', 1, true))
    local proposed = options.format_item(items[4])
    assert(proposed:find('composition trial', 1, true) and proposed:find('unchecked', 1, true))
    assert(options.format_item(items[5]):find('ambiguous', 1, true))
    choose(items[selected])
  end
  vim.ui.input = function(options, done)
    assert(options.default == (selected == 2 and 'empty h.items omega' or 'collect h.key (ap f h.eq)'))
    send = done
  end
  require('sidefang.try').run(buf, { args = '', suggest = true })
  assert(not issued and send)
  send('empty h.items omega')
  assert(issued.term == 'empty h.items omega' and issued.revision == 7 and issued.apply == false)
  selected, issued, send = 4, nil, nil
  require('sidefang.try').run(buf, { args = '', suggest = true })
  assert(not issued and send)
  send('collect h.key (ap f h.eq)')
  assert(issued.term == 'collect h.key (ap f h.eq)' and issued.revision == 7 and issued.apply == false)
  issued, send = nil, nil
  require('sidefang.try').run(buf, { args = '', suggest = true })
  api.nvim_buf_set_lines(peer, 0, -1, false, { 'changed' })
  send('collect h.key (ap f h.eq)')
  assert(not issued, 'an open suggestion prompt must expire when a peer changes')
  assert(api.nvim_get_current_line() == '?goal')
  vim.ui.select, vim.ui.input = select, input
end

local ok, err = xpcall(function()
  check()
  vim.lsp.util.open_floating_preview = floating_preview
  compare()
  suggestions()
end, debug.traceback)
vim.lsp.get_clients = get_clients
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
