local api = vim.api
local function check()
  local root = assert(vim.env.RATTLE_ROOT) .. '/rattle/tests/programs/vec/app'
  vim.cmd.edit(vim.fn.fnameescape(root .. '/src/main.rt'))
  local source = api.nvim_get_current_win()
  local function attached()
    assert(vim.wait(7000, function() return vim.fn.exists(':RattleWorkbench') == 2 end), 'attach: ' .. vim.fn.expand('%'))
  end
  local info = require('sidefang.info')
  local function contents()
    local panel = info.panel()
    if not panel then return 'Panel closed' end
    return table.concat(api.nvim_buf_get_lines(panel.buf, 0, -1, false), '\n')
  end
  local function await(text, timeout)
    assert(vim.wait(timeout or 5000, function() return contents():find(text, 1, true) ~= nil end), contents())
  end
  local function move(win, line, word)
    local text = api.nvim_buf_get_lines(api.nvim_win_get_buf(win), line - 1, line, false)[1]
    api.nvim_win_set_cursor(win, {line, assert(text:find(word, 1, true)) - 1})
    vim.cmd.doautocmd('CursorMoved')
  end
  attached()
  -- Goal names stay on screen while a new answer loads.
  local function answered(name)
    assert(vim.wait(15000, function()
      local panel = info.panel()
      return panel and panel.result and panel.result.origin and panel.result.answer == name
    end), contents())
  end
  move(source, 47, 'sum(')
  vim.cmd('RattleGoals!')
  assert(vim.wait(120000, function() return info.panel().result.proofState == 'empty' end), contents())
  local select = vim.ui.select
  vim.ui.select = function(items, _, choose)
    assert(#items == 2 and items[2].label == 'sum-smaller', vim.inspect(items))
    choose(items[2])
  end
  vim.cmd.RattleWorkbench()
  await('▾ sum-smaller', 120000)
  assert(contents():find('▾ sum%-smaller +3 / 4'), contents())
  vim.ui.select = select
  assert(not info.panel().remaining and info.panel().result.proofState == 'generated', contents())
  vim.cmd.RattleWorkbench()
  vim.cmd.RattleInfo()
  move(source, 47, '+=')
  vim.cmd.RattleWorkbench()
  await('▾ overflow_add-total', 120000)
  local proof = vim.fn.bufwinid(root .. '/proofs/Nodes.antt')
  assert(proof ~= -1 and api.nvim_win_get_cursor(proof)[1] == 70, vim.inspect(vim.fn.winlayout()))
  assert(#api.nvim_tabpage_list_wins(0) == 3)
  local example = vim.json.decode(table.concat(vim.fn.readfile('site/vec.json'), '\n'))
  local src = api.nvim_buf_get_lines(api.nvim_win_get_buf(source), 46, 47, false)[1]
  local proofs = api.nvim_buf_get_lines(api.nvim_win_get_buf(proof), 0, -1, false)
  local goals = info.panel().result.goals
  assert(vim.trim(src) == example.line and #goals == #example.goals)
  for i, goal in ipairs(goals) do
    local expected, answer = example.goals[i], example.answers[i]
    assert(goal.name == expected.name and goal.claim == expected.claim)
    assert(vim.deep_equal(goal.facts, expected.facts) and vim.deep_equal(goal.given, example.given))
    local anchor = goal.source.anchor
    assert(anchor.line == 46 and src:sub(anchor.character + 1, anchor.character + #expected.operation) == expected.operation)
    assert(goal.proof.range.start.line + 1 == answer.line and answer.field == goal.name)
    local code = vim.trim(table.concat(proofs, ' ', answer.line)):gsub('%s+', ' ')
    assert(code:find(answer.field .. ' = ' .. answer.term, 1, true) == 1, goal.name)
  end
  move(source, 48, '+=')
  await('▾ overflow_add-index')
  assert(api.nvim_win_get_cursor(proof)[1] == 71)
  move(source, 47, '+=')
  await('▾ overflow_add-total')
  assert(api.nvim_win_get_cursor(proof)[1] == 70)
  local function selected()
    local panel = info.panel()
    return assert(panel.goals[panel.selected].observation)
  end
  local observed = selected()
  for _, col in ipairs({ 0, assert(src:find('sum(', 1, true)) - 1 }) do
    api.nvim_win_set_cursor(source, { 47, col })
    vim.cmd.doautocmd('CursorMoved')
    assert(vim.wait(5000, function()
      local p = info.panel()
      return p.result.origin and p.result.origin.params.position.character == col
        and #p.result.focus == (col == 0 and 0 or 2)
    end), contents())
    assert(info.panel().selected == 0 and api.nvim_win_get_cursor(proof)[1] == 70, contents())
  end
  move(source, 47, '+=')
  await('▾ overflow_add-total')
  assert(observed.schema == 'proofline.goal-link.v1' and observed.owner == 'impl-Node-sum')
  assert(observed.crate == 'app' and observed.mode == 'generated' and observed.name == 'overflow_add-total')
  api.nvim_set_current_win(proof)
  attached()
  move(proof, 70, 'known.sum')
  answered('overflow_add-total')
  await('▾ overflow_add-total')
  assert(contents():find('▾ overflow_add%-total +4 / 4')
    and contents():find('Generated goals', 1, true) and not contents():find('Generated goals (', 1, true) and contents():find('main.rt:47', 1, true), contents())
  await('Source references')
  assert(vim.deep_equal(observed, selected()), 'answer did not retain source observation')
  assert(contents():find('Assumptions (13)', 1, true) and info.panel().result.reused, contents())
  local client = vim.lsp.get_clients({bufnr=0,name='rattle_lsp'})[1]
  local function request(method, extra)
    local params = vim.tbl_extend('force', vim.lsp.util.make_position_params(0, client.offset_encoding), extra or {})
    local reply = client:request_sync(method, params, 5000, api.nvim_get_current_buf())
    assert(reply and reply.result, vim.inspect(reply))
    return reply.result
  end
  assert(vim.deep_equal(request('proofline/pair').observation, observed))
  local scope = { action = 'references', revision = observed.revision, name = observed.name, observation = observed }
  assert(#request('proofline/explore', scope).items > 0)
  scope.observation = vim.tbl_extend('force', observed, { occurrence = observed.occurrence + 1 })
  assert(request('proofline/explore', scope).status:find('ambiguous'))
  local line
  for _, row in ipairs(info.panel().result.timeline) do
    if row.name == 'sum-smaller' then line = assert(row.proof).range.start.line + 1 end
  end
  move(proof, assert(line), 'sum-smaller')
  answered('sum-smaller')
  local smaller = selected()
  api.nvim_set_current_win(source)
  vim.cmd.doautocmd('CursorMoved')
  answered(nil)
  await('▾ sum-smaller')
  assert(contents():find('▾ sum%-smaller +3 / 4'), contents())
  assert(vim.deep_equal(selected(), smaller) and not info.panel().result.answer)
  api.nvim_set_current_win(proof)
  move(proof, 70, 'value);')
  local hover = request('textDocument/hover')
  assert(hover.contents.value:find('result ≡ specs.sum self.now', 1, true), vim.inspect(hover))
  local function complete(line, input)
    local old = api.nvim_buf_get_lines(0, line - 1, line, false)[1]
    local text = old:match('^(.-λ known%.)') .. ' ' .. input
    api.nvim_buf_set_lines(0, line - 1, line, false, {text .. ' ;'})
    api.nvim_win_set_cursor(0, {line, #text})
    local items = request('textDocument/completion')
    api.nvim_buf_set_lines(0, line - 1, line, false, {old})
    local fields = {}
    for _, item in ipairs(items) do fields[item.label] = item end
    return fields
  end
  local roots = complete(70, 'known.')
  assert(roots.sum and roots.requires and roots['loop-index'], vim.inspect(roots))
  local nested = complete(70, 'known.sum.ensures.')
  assert(nested.value and nested.value.detail:find('result ≡ specs.sum self.now', 1, true), vim.inspect(nested))
  local partial = complete(70, 'known.loop-i')['loop-index']
  assert(partial and partial.textEdit.range['end'].character - partial.textEdit.range.start.character == 6)
  local before = complete(65, 'known.')
  assert(before.at and not before.sum, vim.inspect(before))
  move(proof, 65, 'known.requires')
  answered('sum-requires')
  local linked = api.nvim_win_get_cursor(source)
  assert(linked[1] == 47 and api.nvim_buf_get_lines(api.nvim_win_get_buf(source),46,47,false)[1]:sub(linked[2]+1):match('^sum%('))
  assert(contents():find('Assumptions (12)', 1, true), contents())
  local original = api.nvim_buf_get_lines(0, 69, 70, false)[1]
  local unfinished = original:match('^(.-λ known%.)') .. ' ?goal;'
  api.nvim_buf_set_lines(0, 69, 70, false, { unfinished })
  move(proof, 70, '?goal')
  vim.cmd('RattleGoals!')
  await('⊢ known.loop-index.total + known.sum.result < 256', 120000)
  local function holes()
    return vim.tbl_filter(function(d) return d.code == 'hole' end, vim.diagnostic.get(0))
  end
  assert(vim.wait(3000, function() return #holes() == 1 end), contents())
  assert(holes()[1].lnum == 69 and holes()[1].col == unfinished:find('?goal', 1, true) - 1)
  local buf = api.nvim_get_current_buf()
  local path = api.nvim_buf_get_name(buf)
  local disk = vim.fn.readfile(path, 'b')
  local checked, previousRequest = nil, client.request
  function client:request(method, params, handler, ...)
    if method ~= 'proofline/try' then return previousRequest(self, method, params, handler, ...) end
    checked = nil
    return previousRequest(self, method, params, function(err, result, ...)
      checked = { apply = params.apply, result = result }
      return handler(err, result, ...)
    end, ...)
  end
  local checks = 0
  api.nvim_create_autocmd('LspRequest', { buffer = buf, callback = function(event)
    local request = event.data.request
    if request.method == 'proofline/try' and request.type == 'pending' then checks = checks + 1 end
  end })
  local function attempt(cmd, expected, result)
    local previous, issued = vim.b[buf].lsp_floating_preview, checks
    vim.cmd(cmd)
    assert(checks == issued + 1 and api.nvim_get_current_line() == unfinished, cmd)
    assert(vim.wait(310000, function()
      local win = vim.b[buf].lsp_floating_preview
      return win and win ~= previous and api.nvim_win_is_valid(win)
    end), cmd)
    local popup = api.nvim_win_get_buf(vim.b[buf].lsp_floating_preview)
    local report = table.concat(api.nvim_buf_get_lines(popup, 0, -1, false), '\n')
    assert(report:find(expected, 1, true), report)
    assert(api.nvim_get_current_line() == result, api.nvim_get_current_line())
    assert(vim.bo[buf].modified and vim.deep_equal(disk, vim.fn.readfile(path, 'b')))
    assert(#api.nvim_buf_get_extmarks(buf, api.nvim_create_namespace('sidefang.theorem'), 0, -1, {}) == 0)
    return report
  end
  local term = assert(original:match('λ known%. (.*);$'))
  assert(vim.fn.exists(':RattleTry') == 2)
  vim.cmd.RattlePin()
  assert(info.panel().pinned)
  local refused = attempt('RattleTry! known.requires', 'Diagnostic at candidate', unfinished)
  assert(checked.apply and not checked.result.passed and not checked.result.edit)
  assert(refused:find('- ?goal\n+ known.requires', 1, true), refused)
  local preview = attempt('RattleTry ' .. term, 'Preview only', unfinished)
  assert(checked.apply == false and checked.result.passed and not checked.result.edit)
  assert(preview:find('⊢ known.loop-index.total + known.sum.result < 256', 1, true), preview)
  assert(info.panel().pinned)
  vim.cmd.RattlePin()
  assert(preview:find('- ?goal\n+ ' .. term, 1, true) and preview:find('Diagnostic here · known.requires', 1, true), preview)
  assert(#holes() == 1)
  local input = vim.ui.input
  vim.ui.input = function(opts, submit)
    assert(opts.default == term, vim.inspect(opts))
    submit(opts.default)
  end
  local applied = attempt('RattleTry!', 'Applied in this buffer', original)
  vim.ui.input = input
  assert(checked.apply and checked.result.passed and checked.result.edit.newText == term)
  client.request = previousRequest
  assert(applied:find('Temporary check passed', 1, true), applied)
  print('Sidefang real candidate rejection, preview history and unsaved recheck passed')
  vim.cmd('RattleGoals')
  answered('overflow_add-total')
  assert(vim.wait(3000, function() return #holes() == 0 end))
  vim.cmd.RattleWorkbench()
  assert(api.nvim_get_current_win() == source and vim.bo[vim.fn.bufnr(root .. '/proofs/Nodes.antt')].modified)
  vim.cmd.edit(vim.fn.fnameescape(root .. '/proofs/Nodes.antt'))
  attached()
  move(source, 70, 'known.sum')
  vim.cmd.RattleWorkbench()
  answered('overflow_add-total')
  local upper = vim.fn.bufwinid(root .. '/src/main.rt')
  assert(upper ~= -1 and api.nvim_win_get_cursor(upper)[1] == 47)
  vim.cmd.RattleWorkbench()
  print('Sidefang paired source, proof context, hover, nested completion and reverse jump passed')
end
local ok, err = xpcall(check, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
