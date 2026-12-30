-- One real editor session with a pinned trial worker. Never write the upstream file.
local api = vim.api
local function check()
  assert(vim.env.SIDEFANG_WORKER_BUILD and vim.env.SIDEFANG_WORKER_BUILD:sub(1, 1) == '/')
  local file = assert(vim.env.RATTLE_ROOT) .. '/rattle/tests/programs/vec/app/proofs/Nodes.antt'
  local disk = vim.fn.readfile(file)
  vim.cmd.edit(vim.fn.fnameescape(file))
  local win, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  assert(vim.wait(10000, function() return vim.fn.exists(':RattleGoals') == 2 end), 'LSP attach')
  local info = require('sidefang.info')
  local last = 0
  local function inspect(binder, check_number)
    local row, n = disk[70]:gsub('λ known%. .*;', 'λ ' .. binder .. '. ?answer;')
    assert(n == 1)
    api.nvim_buf_set_lines(buf, 69, 70, true, { row })
    api.nvim_win_set_cursor(win, { 70, assert(row:find('?answer', 1, true)) - 1 })
    vim.cmd('RattleGoals!')
    local goal = binder .. '.loop-index.total + ' .. binder .. '.sum.result < 256'
    local result, panel
    assert(vim.wait(180000, function()
      panel = info.panel()
      result = panel and panel.result
      if not result or (result.revision or 0) <= last then return false end
      local diagnostics = vim.tbl_filter(function(d) return d.code == 'hole' end, vim.diagnostic.get(buf))
      return #diagnostics == 1 and diagnostics[1].lnum == 69 and diagnostics[1].message:find(goal, 1, true)
    end), vim.inspect(result))
    last = result.revision
    assert(not result.reused and (result.held and result.held.check) == check_number, vim.inspect(result))
    panel.folds.details = true
    panel.redraw()
    local lines = table.concat(api.nvim_buf_get_lines(panel.buf, 0, -1, false), '\n')
    assert(lines:find(goal, 1, true) and not lines:find('Crate theorem current', 1, true), lines)
    assert((lines:find('rechecked in session', 1, true) ~= nil) == (check_number ~= nil), lines)
    assert(#api.nvim_buf_get_extmarks(buf, api.nvim_create_namespace('sidefang.theorem'), 0, -1, {}) == 0)
    print('Sidefang', binder, 'revision', last, 'worker', check_number or 'fresh')
  end
  inspect('known')
  dofile('test/worker_ready.lua')(info.panel().result)
  inspect('prior', 2)
  inspect('π', 3)
  assert(vim.deep_equal(disk, vim.fn.readfile(file)))
end
local ok, err = xpcall(check, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
