-- Move between two unsaved answers. Each edit must refresh both diagnostics
-- and put the current hole first without granting a crate verdict.
local api, now = vim.api, vim.uv.hrtime
local function run()
  assert(vim.env.SIDEFANG_WORKER_BUILD, 'Set SIDEFANG_WORKER_BUILD to the pinned worker')
  local path = assert(vim.env.RATTLE_ROOT) .. '/rattle/tests/programs/vec/app/proofs/Nodes.antt'
  local disk = vim.fn.readfile(path)
  vim.cmd.edit(vim.fn.fnameescape(path))
  local win, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  assert(vim.wait(10000, function() return vim.fn.exists(':RattleGoals') == 2 end))
  local info = require('sidefang.info')
  local names, binders = { '?target', '?other' }, {}
  local function edit(i, binder)
    local row, n = disk[69 + i]:gsub('λ known%. .*;', 'λ ' .. binder .. '. ' .. names[i] .. ';')
    assert(n == 1)
    binders[i] = binder
    api.nvim_buf_set_lines(buf, 68 + i, 69 + i, true, { row })
    api.nvim_win_set_cursor(win, { 69 + i, assert(row:find('?', 1, true)) - 1 })
  end

  local last = 0
  local function inspect(i, binder, check, automatic)
    edit(i, binder)
    local start = now()
    if automatic then
      api.nvim_exec_autocmds('TextChangedI', { buffer = buf })
      assert(info.panel().stale and vim.wo[info.panel().win].winbar:find('editing'))
    else
      vim.cmd('RattleGoals!')
    end
    local expected = {
      binders[1] .. '.loop-index.total + ' .. binders[1] .. '.sum.result < 256',
      binders[2] .. '.loop-index.index + 1 <',
    }
    local label = ('Hole %d / 2 · %s'):format(i, names[i])
    local result, current
    local ok = vim.wait(180000, function()
      local panel = info.panel()
      result = panel and panel.result
      if not result or panel.stale or (result.revision or 0) <= last then return false end
      current = table.concat(api.nvim_buf_get_lines(panel.buf, 0, -1, false), '\n')
      local diagnostics = vim.tbl_filter(function(d) return d.code == 'hole' end, vim.diagnostic.get(buf))
      if #diagnostics ~= 2 then return false end
      for _, d in ipairs(diagnostics) do
        local claim = expected[d.lnum - 68]
        if not claim or not d.message:find(claim, 1, true) then return false end
      end
      local first = current:find('⊢ ' .. expected[i], 1, true)
      local second = current:find('⊢ ' .. expected[3 - i], 1, true)
      return diagnostics[1].lnum ~= diagnostics[2].lnum and current:find(label, 1, true)
        and first and second and first < second and not current:find('Crate theorem current', 1, true)
    end, 5)
    assert(ok, current or vim.inspect(result and { result.status, result.worker, result.revision }))
    last = result.revision
    assert(not result.reused and (result.held and result.held.check) == check, vim.inspect(result.held))
    assert(#api.nvim_buf_get_extmarks(buf, api.nvim_create_namespace('sidefang.theorem'), 0, -1, {}) == 0)
    print(('Sidefang %s %s revision %d worker %s %.1f ms'):format(names[i], binder, last, check or 'cold', (now() - start) / 1e6))
  end
  edit(2, 'known')
  inspect(1, 'known')
  dofile('test/worker_ready.lua')(info.panel().result)
  inspect(2, 'prior', 2)
  for i = 1, tonumber(vim.env.SIDEFANG_LIVE_SAMPLES or '3') do inspect(2 - i % 2, 'π' .. i, i + 2, true) end
  assert(vim.bo[buf].modified and vim.deep_equal(disk, vim.fn.readfile(path)))
end
local ok, err = xpcall(run, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
