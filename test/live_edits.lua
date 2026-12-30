-- A real, unsaved proof edit. Measure from TextChangedI to current text and diagnostics.
local api, now = vim.api, vim.uv.hrtime
local function run()
  local control = vim.env.SIDEFANG_LIVE_CONTROL == '1'
  assert(control == (vim.env.SIDEFANG_WORKER_BUILD == nil),
    'Set the pinned worker or run without it using SIDEFANG_LIVE_CONTROL=1')
  local crate = vim.env.SIDEFANG_LIVE_CRATE or 'vec/app'
  local separate = crate == 'separate/c'
  assert(separate or crate == 'vec/app')
  local path = assert(vim.env.RATTLE_ROOT) .. '/rattle/tests/programs/' .. crate
    .. (separate and '/proofs/Lib.antt' or '/proofs/Nodes.antt')
  local line = separate and 63 or 70
  local disk = vim.fn.readfile(path)
  vim.cmd.edit(vim.fn.fnameescape(path))
  local win, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  assert(vim.wait(10000, function() return vim.fn.exists(':RattleGoals') == 2 end))
  if vim.env.SIDEFANG_LIVE_PREPARE == '1' then dofile('test/prepare.lua')(buf) end
  local info = require('sidefang.info')
  local last = 0
  local function inspect(binder, automatic)
    local row, n = (separate and disk[63] .. disk[64] or disk[70]):gsub('λ known%. .*;', 'λ ' .. binder .. '. ?answer;')
    assert(n == 1)
    api.nvim_buf_set_lines(buf, line - 1, separate and 64 or line, true, separate and { row, '' } or { row })
    api.nvim_win_set_cursor(win, { line, assert(row:find('?answer', 1, true)) - 1 })
    local start = now()
    if automatic then
      api.nvim_exec_autocmds('TextChangedI', { buffer = buf })
      assert(info.panel().stale and vim.wo[info.panel().win].winbar:find('editing'))
    else
      vim.cmd('RattleGoals!')
    end
    local goal = separate and binder .. '.score.result + ' .. binder .. '.baseline.result < 256'
      or binder .. '.loop-index.total + ' .. binder .. '.sum.result < 256'
    local result, panel, diagnostics
    local ok = vim.wait(180000, function()
      panel = info.panel()
      result = panel and panel.result
      if not result or panel.stale or (result.revision or 0) <= last then return false end
      local current = table.concat(api.nvim_buf_get_lines(panel.buf, 0, -1, false), '\n')
      diagnostics = vim.tbl_filter(function(d) return d.code == 'hole' end, vim.diagnostic.get(buf))
      return #diagnostics == 1 and diagnostics[1].lnum == line - 1 and diagnostics[1].message:find(goal, 1, true)
        and current:find(goal, 1, true) and not current:find('Crate theorem current', 1, true)
    end, 5)
    assert(ok, vim.inspect(result and { result.status, result.worker, result.revision }))
    last = result.revision
    assert(not result.reused, vim.inspect(result))
    if control then assert(not result.held and result.worker == 'disabled') end
    local check = result.held and result.held.check
    assert(#api.nvim_buf_get_extmarks(buf, api.nvim_create_namespace('sidefang.theorem'), 0, -1, {}) == 0)
    print(vim.json.encode({ name = binder, revision = last, worker = check or 'cold',
      ms = (now() - start) / 1e6, driver = result.driver, diagnostic = vim.fn.sha256(diagnostics[1].message), held = result.held }))
    return result
  end
  assert(not inspect('known').held)
  local second = inspect('prior')
  if not control and not second.held then
    dofile('test/worker_ready.lua')(second)
    second = inspect('primed')
  end
  if not control then assert(second.held and second.held.check == 2, vim.inspect(second.held)) end
  for i = 1, tonumber(vim.env.SIDEFANG_LIVE_SAMPLES or '3') do
    local edited = inspect('π' .. i, true)
    if not control then assert(edited.held and edited.held.check == i + 2, vim.inspect(edited.held)) end
  end
  assert(vim.deep_equal(disk, vim.fn.readfile(path)))
end
local ok, err = xpcall(run, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
