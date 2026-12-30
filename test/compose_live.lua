-- Opt in with the pinned fixtures, resolved set/tree source and the real checker.
local api = vim.api
local function run()
  local crate = vim.env.SIDEFANG_LIVE_CRATE or 'set/tree'
  local cases = {
    ['set/tree'] = {
      line = 105, original = 'same_keys known.args.key (ap keys known.in-None.is)',
      hint = 'composition trial · unchecked',
    },
    ['inputs/variable'] = {
      line = 44, original = 'at_zero known.in-Some.field-0.now _ known.element-value.is',
      term = 'at_zero known.in-Some.field-0.now known.element-value.value known.element-value.is',
      hint = 'arg 3 generated equality',
    },
    head = {
      line = 86, original = 'may_begin', answer = 'stdout_session-requires',
      hint = 'MayStart',
    },
    ['cp/named'] = {
      line = 108, original = 'at_most it.0 it.3 known.in_ok-written.is it.1.at_most',
      answer = 'split_at-bytes-2-requires', hint = 'composition trial · unchecked',
    },
  }
  local case = assert(cases[crate], 'unknown suggestion example')
  local answer = case.answer or 'returns'
  local file = assert(vim.env.RATTLE_ROOT) .. '/rattle/tests/programs/' .. crate .. '/proofs/Lib.antt'
  local term = case.term or case.original
  local disk = vim.fn.readfile(file, 'b')
  local first, last = disk[case.line]:find(case.original, 1, true)
  assert(first, 'expected the pinned ' .. crate .. ' proof on line ' .. case.line)
  vim.cmd.edit(vim.fn.fnameescape(file))
  local buf = api.nvim_get_current_buf()
  assert(vim.wait(10000, function() return vim.fn.exists(':RattleSuggest') == 2 end))
  api.nvim_buf_set_text(buf, case.line - 1, first - 1, case.line - 1, last, { '?probe' })
  api.nvim_win_set_cursor(0, { case.line, first - 1 })
  local tick = api.nvim_buf_get_changedtick(buf)
  local info = require('sidefang.info')
  local function goals(command)
    vim.cmd(command)
    local result
    assert(vim.wait(180000, function()
      local panel = info.panel()
      result = panel and panel.result
      return result and result.origin and not panel.stale
    end), 'timed out waiting for ' .. command)
    assert(result.answer == answer and result.detached == false, result.status)
    return result
  end
  local generated = goals('RattleGoals')
  assert(generated.proofState == 'generated' and vim.tbl_contains(generated.focus, answer), generated.status)
  local remaining = goals('RattleGoals!')
  assert(remaining.remaining and remaining.revision == generated.revision, remaining.status)
  local function reported()
    for _, d in ipairs(vim.diagnostic.get(buf, { lnum = case.line - 1 })) do
      if d.code == 'hole' and d.col == first - 1 then return true end
    end
  end
  assert(vim.wait(3000, reported), 'missing live hole diagnostic')

  local client = assert(vim.lsp.get_clients({ bufnr = buf, name = 'rattle_lsp' })[1])
  local request, select, input = client.request, vim.ui.select, vim.ui.input
  local picker, prompt, issued, checked
  function client:request(method, params, reply, ...)
    if method ~= 'proofline/try' then return request(self, method, params, reply, ...) end
    issued = params
    return request(self, method, params, function(err, result, ...)
      checked = result
      return reply(err, result, ...)
    end, ...)
  end
  vim.ui.select = function(items, opts, choose) picker = { items = items, opts = opts, choose = choose } end
  vim.ui.input = function(opts, send) prompt = { term = opts.default, send = send } end
  vim.cmd.RattleSuggest()
  assert(vim.wait(10000, function() return picker ~= nil end), 'no live suggestions')
  local choice
  for _, item in ipairs(picker.items) do
    if item.application == term and picker.opts.format_item(item):find(case.hint, 1, true) then
      choice = item
    end
  end
  picker.choose(assert(choice, vim.inspect(picker.items)))
  vim.ui.select, vim.ui.input = select, input
  assert(prompt and prompt.term == term and not issued, 'expected an unchecked, editable trial')
  prompt.send(prompt.term)
  assert(issued and issued.term == term and issued.apply == false and issued.revision == remaining.revision)
  assert(vim.wait(310000, function()
    local win = vim.b[buf].lsp_floating_preview
    return checked and win and api.nvim_win_is_valid(win)
  end), vim.inspect(checked))
  client.request = request
  assert(checked.outcome == 'passed' and checked.passed and checked.detached == false, checked.status)
  assert(checked.proofState == 'preview' and checked.revision == issued.revision and not checked.edit and not checked.verified)
  local popup = api.nvim_win_get_buf(vim.b[buf].lsp_floating_preview)
  local text = table.concat(api.nvim_buf_get_lines(popup, 0, -1, false), '\n')
  assert(text:find('Preview only', 1, true) and text:find('- ?probe\n+ ' .. term, 1, true), text)
  assert(api.nvim_buf_get_changedtick(buf) == tick and vim.bo[buf].modified and reported())
  assert(vim.deep_equal(disk, vim.fn.readfile(file, 'b')))
  assert(#api.nvim_buf_get_extmarks(buf, api.nvim_create_namespace('sidefang.theorem'), 0, -1, {}) == 0)
  print('Sidefang ' .. crate .. ' suggestion passed a temporary check without editing the proof')
end

local ok, err = xpcall(run, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
