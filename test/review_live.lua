local api = vim.api
local proposals = vim.fn.tempname()
local function review()
  local file = assert(vim.env.PROOFLINE_VEC) .. '/proofs/Nodes.antt'
  local disk = vim.fn.readfile(file)
  vim.cmd.edit(vim.fn.fnameescape(file))
  local source, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  assert(vim.wait(10000, function() return vim.fn.exists(':RattleReview') == 2 end))
  local answer = assert(disk[70]:match('λ known%. (.*);$'))
  local term = answer:gsub(', ', ',\n      ', 1)
  local hole = disk[70]:gsub('λ known%. .*;', 'λ known. ?target;')
  api.nvim_buf_set_lines(buf, 69, 70, true, { hole })
  api.nvim_win_set_cursor(source, { 70, assert(hole:find('?', 1, true)) - 1 })
  vim.cmd('RattleGoals!')
  assert(vim.wait(180000, function()
    for _, diagnostic in ipairs(vim.diagnostic.get(buf)) do
      if diagnostic.code == 'hole' and diagnostic.lnum == 69 then return true end
    end
  end), 'missing live hole')
  api.nvim_set_current_win(source)
  vim.fn.writefile({ vim.json.encode({
    { id = 'direct', term = 'known.requires' }, { id = 'arithmetic', term = term },
  }) }, proposals)
  vim.cmd('RattleReview ' .. vim.fn.fnameescape(proposals))
  local scratch = api.nvim_get_current_buf()
  assert(vim.bo[scratch].filetype == 'sidefang-review')
  local function contents()
    if not api.nvim_buf_is_valid(scratch) then return 'Review closed' end
    return table.concat(api.nvim_buf_get_lines(scratch, 0, -1, false), '\n')
  end
  assert(vim.wait(480000, function()
    return contents():find('Temporary pass') or not api.nvim_buf_is_valid(scratch)
  end), contents())
  assert(contents():find('Rejected here') and contents():find('Temporary pass'), contents())
  assert(api.nvim_buf_get_lines(buf, 69, 70, true)[1] == hole)
  vim.cmd('normal j')
  assert(contents():find('Replacement · arithmetic'), contents())
  print(contents())
  local original = vim.ui.select
  vim.ui.select = function(items, _, cb)
    assert(items[2] == 'Check and apply')
    cb(items[2])
  end
  vim.cmd('normal a')
  vim.ui.select = original
  assert(vim.wait(240000, function() return contents():find('Unsaved') or not api.nvim_buf_is_valid(scratch) end), contents())
  assert(contents():find('Unsaved') and not contents():find('Temporary pass'), contents())
  assert(api.nvim_get_current_win() == source)
  local expected = hole:gsub('%?target', function() return term end)
  assert(table.concat(api.nvim_buf_get_lines(buf, 69, 71, true), '\n') == expected, 'wrong edit')
  assert(vim.bo[buf].modified and vim.deep_equal(disk, vim.fn.readfile(file)))
  print('Checked both proposals and applied the selected expression only in memory')
end
local ok, err = xpcall(review, debug.traceback)
vim.fn.delete(proposals)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
