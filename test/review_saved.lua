local api = vim.api
local function run()
  local dir = assert(vim.env.REVIEW_DIR)
  local app = dir .. '/rattle/tests/programs/vec/app'
  local proof = app .. '/proofs/Nodes.antt'
  assert(vim.env.PROOFLINE_VEC == app and vim.uv.fs_realpath(proof) == proof)
  vim.cmd.edit(vim.fn.fnameescape(proof))
  local source, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  api.nvim_win_set_cursor(source, { 70, vim.fn.stridx(vim.fn.getline(70), '?target') })
  assert(vim.wait(10000, function() return vim.fn.exists(':RattleReview') == 2 end))
  vim.cmd('RattleGoals!')
  assert(vim.wait(180000, function()
    for _, diagnostic in ipairs(vim.diagnostic.get(buf)) do
      if diagnostic.code == 'hole' and diagnostic.lnum == 69 then return true end
    end
  end), 'No reported hole')
  api.nvim_set_current_win(source)
  vim.cmd('RattleReview ' .. vim.fn.fnameescape(dir .. '/review.json'))
  local panel, scratch = api.nvim_get_current_win(), api.nvim_get_current_buf()
  local function contents()
    if not api.nvim_buf_is_valid(scratch) then return 'closed' end
    return table.concat(api.nvim_buf_get_lines(scratch, 0, -1, false), '\n')
  end
  local function wait(text)
    local ok = vim.wait(360000, function()
      local value = contents()
      return value == 'closed' or value:find('No saved verification', 1, true)
        or value:find('No unique generated context', 1, true) or value:find(text, 1, true) ~= nil
    end)
    assert(ok and contents():find(text, 1, true), contents())
    print(text)
  end
  wait('Temporary pass')
  assert(contents():find('Rejected here'))
  vim.cmd('normal j')
  vim.cmd('normal g')
  wait('Fact ·')
  local input = vim.ui.input
  vim.ui.input = function(_, cb) cb(dir .. '/base/tests/programs/vec/app') end
  vim.cmd('normal b')
  vim.ui.input = input
  wait('Saved contracts')
  print(contents():sub(1, 920))
  local select = vim.ui.select
  vim.ui.select = function(items, _, cb) cb(items[2]) end
  vim.cmd('normal a')
  vim.ui.select = select
  wait('Unsaved')
  assert(not contents():find('Temporary pass') and api.nvim_get_current_win() == source)
  assert(vim.bo[buf].modified and vim.fn.readfile(proof)[70]:find('?target', 1, true))
  vim.cmd.write()
  api.nvim_set_current_win(panel)
  wait('Saved · press v')
  vim.cmd('normal v')
  wait('Verified · saved crate')
  vim.cmd('normal r')
  wait('Replayed · fresh verification passed')
  print(contents())
  vim.cmd('normal q')
end
local ok, err = xpcall(run, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
