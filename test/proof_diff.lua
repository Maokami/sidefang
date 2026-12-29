local api = vim.api
local get_clients, show = vim.lsp.get_clients, vim.lsp.util.open_floating_preview
local path = vim.fn.tempname() .. '.antt'
local function check()
  local compare = require('sidefang.proof_diff')
  local buf = api.nvim_get_current_buf()
  api.nvim_buf_set_name(buf, path)
  vim.cmd('noautocmd setlocal filetype=antt')
  local first = 'before = λ 🐍. ?target'
  local other = 'later = ?other'
  vim.fn.writefile({ 'before = old', other }, path)
  api.nvim_buf_set_lines(buf, 0, -1, true, { first, other })
  local peer = api.nvim_create_buf(true, false)
  local client = { id = 90, offset_encoding = 'utf-16', attached_buffers = { [buf] = true, [peer] = true } }
  vim.lsp.get_clients = function() return { client } end
  compare.setup(buf, client)
  local preview
  vim.lsp.util.open_floating_preview = function(lines, syntax)
    assert(syntax == 'diff')
    preview = table.concat(lines, '\n')
  end
  local function contains(text)
    assert(preview and preview:find(text, 1, true), vim.inspect(preview))
  end
  vim.cmd('RattleProofDiff')
  contains('-before = old')
  contains('+' .. first)
  api.nvim_buf_set_lines(buf, 1, 2, true, { other .. ' -- still open' })
  vim.cmd('RattleProofDiff')
  contains('-' .. other)
  contains('+' .. other .. ' -- still open')
  assert(not preview:find('-before = old', 1, true))
  local tick = api.nvim_buf_get_changedtick(buf)
  local start = first:find('?', 1, true) - 1
  api.nvim_win_set_cursor(0, { 1, start })
  local pos = vim.str_utfindex(first, 'utf-16', start)
  local pending
  function client:request(method, params, receive, target)
    assert(target == nil, 'flush all attached buffers for candidate previews')
    assert(method == 'proofline/try' and params.term == 'use proof' and params.apply == false)
    assert(params.position.character == pos and params.textDocument.uri == vim.uri_from_bufnr(buf))
    pending = receive
    return true
  end
  local function ask()
    preview = nil
    vim.cmd('RattleProofDiff use proof')
    return {
      revision = 9, proofState = 'preview', detached = false, passed = false,
      original = '?target', range = { start = { line = 0, character = pos }, ['end'] = { line = 0, character = pos + 7 } },
      evidence = { kind = 'otherHoles', issues = {
        { file = 'proofs/More.antt', diagnostic = { code = 'hole', message = 'this hole needs `B`',
          range = { start = { line = 6 } } } },
      } },
      application = { kind = 'fits', before = { { claim = 'A' } }, after = {} },
    }
  end
  local reply = ask()
  pending(nil, reply)
  contains('+' .. first:gsub('%?target', 'use proof'))
  contains('Before · A')
  contains('Fits selected hole only')
  contains('proofs/More.antt:7')
  contains('no theorem verdict')
  reply = ask()
  reply.application = { kind = 'goals', before = { { claim = 'A' } }, after = { { name = 'inner', claim = 'B → A' } } }
  pending(nil, reply)
  contains('After ?inner · B → A')
  reply = ask()
  reply.application = nil
  pending(nil, reply)
  contains('Local checker unavailable')
  reply = ask()
  reply.evidence = { kind = 'inconclusive', issues = {} }
  reply.application = { kind = 'undecided', reason = 'stopped early', after = { { claim = 'ignore this' } } }
  pending(nil, reply)
  contains('Inconclusive')
  contains('stopped early')
  assert(not preview:find('ignore this'))
  reply = ask()
  reply.detached = true
  pending(nil, reply)
  contains('Detached preview')
  assert(not preview:find('Fits selected hole only'))
  reply = ask()
  reply.detached, reply.evidence, reply.status = nil, nil, 'checker timeout'
  pending(nil, reply)
  contains('Unavailable · scope unknown')
  contains('checker timeout')
  assert(not preview:find('Detached preview'))
  reply = ask()
  reply.proofState = 'invalidated'
  pending(nil, reply)
  assert(not preview)
  reply = ask()
  reply.edit = { range = reply.range, newText = 'unexpected' }
  pending(nil, reply)
  assert(not preview)
  reply = ask()
  api.nvim_buf_set_lines(peer, 0, -1, true, { 'changed' })
  pending(nil, reply)
  assert(not preview)
  reply = ask()
  reply.original = '?wrong'
  pending(nil, reply)
  assert(not preview)
  assert(api.nvim_buf_get_changedtick(buf) == tick)
  assert(vim.deep_equal(vim.fn.readfile(path), { 'before = old', other }))
  assert(not pcall(vim.cmd, 'RattleProofDiff! use proof'))
  vim.lsp.util.open_floating_preview = show
  vim.cmd('RattleProofDiff')
  local float = vim.tbl_filter(function(win)
    return api.nvim_win_get_config(win).relative ~= ''
  end, api.nvim_list_wins())[1]
  local scratch = api.nvim_win_get_buf(assert(float))
  assert(not vim.bo[scratch].modifiable and vim.bo[scratch].buftype == 'nofile')
  assert(api.nvim_get_current_buf() == buf and api.nvim_buf_get_changedtick(buf) == tick)
  print('Sidefang read-only proof comparisons passed')
end
local ok, err = xpcall(check, debug.traceback)
vim.lsp.get_clients, vim.lsp.util.open_floating_preview = get_clients, show
vim.fn.delete(path)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
