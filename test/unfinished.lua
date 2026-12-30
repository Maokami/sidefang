local api = vim.api
local function check()
  local file = assert(vim.env.RATTLE_ROOT) .. '/rattle/tests/programs/vec/app/proofs/Nodes.antt'
  local disk = vim.fn.readfile(file)
  vim.cmd.edit(vim.fn.fnameescape(file))
  local source, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  assert(vim.wait(7000, function() return vim.fn.exists(':RattleNextHole') == 2 end))
  local original = api.nvim_buf_get_lines(buf, 69, 71, true)
  local term = assert(original[1]:match('λ known%. (.*);$'))
  local edits = {
    (original[1]:gsub('λ known%. .*;', 'λ known. ?target+tail;')),
    (original[2]:gsub('λ known%. .*;', 'λ known. ?other;')),
  }
  api.nvim_buf_set_lines(buf, 69, 71, true, edits)
  local function position(line)
    return { line, assert(edits[line - 69]:find('?', 1, true)) - 1 }
  end
  api.nvim_win_set_cursor(source, position(70))
  vim.cmd('RattleGoals!')
  local info = require('sidefang.info')
  local panel = assert(info.panel())
  local function contents()
    return table.concat(api.nvim_buf_get_lines(panel.buf, 0, -1, false), '\n')
  end
  local function await(value, ms)
    assert(vim.wait(ms or 6000, function() return contents():find(value, 1, true) end), contents())
  end
  local function diagnostics()
    return vim.tbl_filter(function(d) return d.code == 'hole' end, vim.diagnostic.get(buf))
  end
  local leader = vim.g.maplocalleader or '\\'
  assert(vim.fn.maparg(leader .. 'n', 'n'):find('RattleNextHole'))
  assert(vim.fn.maparg(leader .. 'N', 'n'):find('RattlePrevHole'))
  await('Hole 1 / 2', 120000)
  await('⊢ known.loop-index.total + known.sum.result < 256')
  assert(vim.wait(3000, function() return #diagnostics() == 2 end), contents())
  local function jump(key, line)
    api.nvim_feedkeys(vim.keycode(key), 'x', false)
    assert(vim.wait(6000, function()
      return api.nvim_get_current_win() == source and vim.deep_equal(api.nvim_win_get_cursor(source), position(line))
    end), key .. ' · ' .. contents())
    vim.cmd.doautocmd('CursorMoved')
    await(('Hole %d / 2'):format(line - 69))
  end
  jump(leader .. 'n', 71)
  await('⊢ known.loop-index.index + 1 <')
  jump(leader .. 'N', 70)
  api.nvim_set_current_win(panel.win)
  jump(']h', 71)
  api.nvim_set_current_win(panel.win)
  jump('[h', 70)

  local show, preview = vim.lsp.util.open_floating_preview
  local observer = vim.env.SIDEFANG_APPLICATION_BUILD
  local observing = observer and observer:sub(1, 1) == '/'
  vim.lsp.util.open_floating_preview = function(lines) preview = table.concat(lines, '\n') end
  local function candidate(expression, message, observation)
    preview = nil
    vim.cmd('RattleTry! ' .. expression)
    assert(vim.wait(310000, function() return preview ~= nil end), contents())
    assert(preview:find(message, 1, true) and not preview:find('Applied in this buffer'), preview)
    if observing then
      assert(preview:find('Checker · ' .. observation, 1, true), preview)
      -- The report preserves the power of two. The CLI prints its value above.
      assert(preview:find('Before · known.loop-index.total + known.sum.result < 2 ^ 8', 1, true), preview)
      if observation == 'unfinished term' then
        assert(preview:find('After ?inner · suc (known.loop-index.total + sum known.at.result.now) ≤ 2 ^ 8', 1, true), preview)
      else
        assert(not preview:find('After ?inner', 1, true), preview)
      end
    else
      assert(not preview:find('Checker · ', 1, true), preview)
    end
    assert(vim.deep_equal(edits, api.nvim_buf_get_lines(buf, 69, 71, true)))
    assert(#diagnostics() == 2)
    assert(#api.nvim_buf_get_extmarks(buf, api.nvim_create_namespace('sidefang.theorem'), 0, -1, {}) == 0)
  end
  local select, input = vim.ui.select, vim.ui.input
  local offered, suggested
  vim.ui.select = function(items, opts, choose)
    assert(opts.prompt:find('unchecked') and items[1].application == 'known')
    for _, item in ipairs(items) do
      if item.application == 'with_this_child _' then
        offered = opts.format_item(item)
        choose(item)
        return
      end
    end
    error(vim.inspect(items))
  end
  vim.ui.input = function(opts, done)
    suggested = opts.default
    done('known.requires')
  end
  assert(vim.fn.maparg(leader .. 'L', 'n'):find('RattleSuggest'))
  api.nvim_feedkeys(vim.keycode(leader .. 'L'), 'x', false)
  assert(vim.wait(6000, function() return suggested ~= nil end), contents())
  assert(suggested == 'with_this_child _' and offered:find('fill 1') and offered:find('arg 1')
    and offered:find('Source line') and offered:find('impl%-Node%-sum'))
  assert(vim.wait(310000, function() return preview ~= nil end), contents())
  assert(preview:find('Diagnostic at candidate · proofs/Nodes.antt:70', 1, true), preview)
  assert(vim.deep_equal(edits, api.nvim_buf_get_lines(buf, 69, 71, true)))
  vim.ui.input = function() error('inspection should not start a trial') end
  vim.ui.select = function(items, opts, choose)
    assert(opts.prompt:find('inspect declaration'))
    for _, item in ipairs(items) do
      if item.label == 'with_this_child' then
        assert(item.evidence == 'source' and item.uri == vim.uri_from_bufnr(buf))
        choose(item)
        return
      end
    end
    error(vim.inspect(items))
  end
  vim.cmd('RattleSuggest!')
  assert(vim.wait(6000, function() return api.nvim_win_get_cursor(source)[1] == 44 end), contents())
  assert(vim.deep_equal(edits, api.nvim_buf_get_lines(buf, 69, 71, true)))
  api.nvim_win_set_cursor(source, position(70))
  vim.ui.select, vim.ui.input = select, input
  candidate('known.requires', 'Diagnostic at candidate · proofs/Nodes.antt:70', 'this term is refused')
  candidate(term, 'Only other holes reported · proofs/Nodes.antt:71', 'this term fits its hole')
  candidate('?inner', 'Candidate inconclusive', 'undecided · the checker omitted an inner hole')
  if observing then
    candidate('rw known.sum.ensures.value ?inner', 'Candidate inconclusive', 'unfinished term')
  end
  assert(vim.fn.exists(':RattleProofDiff') == 2)
  preview = nil
  vim.cmd('RattleProofDiff ' .. term)
  assert(vim.wait(310000, function() return preview ~= nil end), contents())
  assert(preview:find('-' .. edits[1], 1, true) and preview:find('+' .. original[1], 1, true), preview)
  assert(preview:find('Only other holes reported', 1, true) and preview:find('proofs/Nodes.antt:71', 1, true), preview)
  assert(preview:find('no theorem verdict', 1, true), preview)
  assert(preview:find(observing and 'Fits selected hole only' or 'Local checker unavailable', 1, true), preview)
  assert(vim.deep_equal(edits, api.nvim_buf_get_lines(buf, 69, 71, true)))
  assert(#diagnostics() == 2)
  assert(#api.nvim_buf_get_extmarks(buf, api.nvim_create_namespace('sidefang.theorem'), 0, -1, {}) == 0)
  vim.lsp.util.open_floating_preview = show
  assert(vim.deep_equal(disk, vim.fn.readfile(file)))
  print('Sidefang two-hole navigation, candidate attribution and unchanged theorem state passed')
end
local ok, err = xpcall(check, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
