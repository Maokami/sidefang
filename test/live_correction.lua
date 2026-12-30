-- Two rapid, unsaved edits after a genuine field error. No worker handles these forms.
local api, now = vim.api, vim.uv.hrtime
local function run()
  local crate = vim.env.SIDEFANG_LIVE_CRATE or 'vec/app'
  local separate = crate == 'separate/c'
  assert(separate or crate == 'vec/app')
  local path = assert(vim.env.RATTLE_ROOT) .. '/rattle/tests/programs/' .. crate
    .. (separate and '/proofs/Lib.antt' or '/proofs/Nodes.antt')
  local line = separate and 64 or 70
  local disk = vim.fn.readfile(path)
  local prefix = assert(disk[line]:match(separate and '^(%s+)omega only ' or '^(.*λ known%. )'))
  vim.cmd.edit(vim.fn.fnameescape(path))
  local win, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  assert(vim.wait(10000, function() return vim.fn.exists(':RattleGoals') == 2 end))
  local burst = vim.env.SIDEFANG_LIVE_STARTUP == '1'
  assert(not burst or vim.env.SIDEFANG_LIVE_PREPARE ~= '1', 'startup burst requires cold dependencies')
  if vim.env.SIDEFANG_LIVE_PREPARE == '1' then dofile('test/prepare.lua')(buf) end
  local info = require('sidefang.info')
  local last, transient = 0, false
  api.nvim_create_autocmd('DiagnosticChanged', { buffer = buf, callback = function(event)
    for _, d in ipairs(event.data.diagnostics) do
      if d.message:find('sidefang_transient', 1, true) then transient = true end
    end
  end })
  local function put(row)
    api.nvim_buf_set_lines(buf, line - 1, line, true, { row })
    api.nvim_win_set_cursor(win, { line, #prefix })
  end
  local function inspect(fixed)
    local start = now()
    local latest = start
    if burst and not fixed then
      -- Issue the next edit while a cold, explicitly requested check is outstanding.
      put(prefix .. 'known.sidefang_transient0;')
      vim.cmd('RattleGoals!')
      for i, delay in ipairs({ 1200, 2800 }) do
        vim.wait(delay, function() return transient end, 10)
        local panel = info.panel()
        local pending = panel.pending
        assert(not transient and pending and pending.buf == buf and pending.serial == panel.serial
          and pending.tick == api.nvim_buf_get_changedtick(buf),
          panel.result and panel.result.status or 'expected a pending trial for the current text')
        latest = now()
        put(prefix .. (i == 1 and 'known.sidefang_transient1;' or 'known.sidefang_absent;'))
        api.nvim_exec_autocmds('TextChangedI', { buffer = buf })
        assert(info.panel().stale)
      end
    elseif fixed then
      api.nvim_exec_autocmds('TextChangedI', { buffer = buf })
      assert(info.panel().stale)
    else
      vim.cmd('RattleGoals!')
    end
    local result, digest
    local ok = vim.wait(180000, function()
      local panel = info.panel()
      result = panel and panel.result
      if not result or panel.stale or (result.revision or 0) <= last then return false end
      local view = table.concat(api.nvim_buf_get_lines(panel.buf, 0, -1, false), '\n')
      if view:find('Checking line', 1, true) then return false end
      if view:find('sidefang_transient', 1, true) then transient = true end
      local ds = vim.diagnostic.get(buf)
      local absent = view:find('sidefang_absent', 1, true)
      if fixed then return not absent and #ds == 0 and #(result.issues or {}) == 0 end
      if absent and #ds == 1 and ds[1].lnum == line - 1 and ds[1].message:find('sidefang_absent', 1, true) then
        digest = vim.fn.sha256(ds[1].message)
        return #(result.issues or {}) > 0
      end
    end, 10)
    assert(ok and not transient, vim.inspect(result and { result.status, result.worker, result.revision }))
    assert(not result.held and not result.reused and result.timeline)
    assert(#api.nvim_buf_get_extmarks(buf, api.nvim_create_namespace('sidefang.theorem'), 0, -1, {}) == 0)
    last = result.revision
    print(vim.json.encode({ name = fixed and 'correction' or 'error', diagnostic = digest,
      latestMs = burst and not fixed and (now() - latest) / 1e6 or nil,
      ms = (now() - start) / 1e6, driver = result.driver, worker = result.worker, revision = last }))
  end
  if not burst then put(prefix .. 'known.sidefang_absent;') end
  inspect(false)
  put(prefix .. 'known.sidefang_transient;')
  api.nvim_exec_autocmds('TextChangedI', { buffer = buf })
  assert(info.panel().stale)
  put(disk[line])
  inspect(true)
  assert(vim.deep_equal(disk, vim.fn.readfile(path)))
  assert(vim.deep_equal(disk, api.nvim_buf_get_lines(buf, 0, -1, true)))
end
local ok, err = xpcall(run, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
