-- Compare cold one-shot CLI processes with an attached LSP on identical saved input.
local api = vim.api
local function run()
  local root = assert(vim.env.PROOFLINE_VEC)
  local start = vim.uv.hrtime()
  local function elapsed() return (vim.uv.hrtime() - start) / 1e6 end
  vim.cmd.edit(vim.fn.fnameescape(root .. '/src/main.rt'))
  local buf = api.nvim_get_current_buf()
  assert(vim.wait(8000, function() return vim.fn.exists(':RattleGoals') == 2 end))
  local client = assert(vim.lsp.get_clients({ bufnr = buf, name = 'rattle_lsp' })[1])
  local times = { attachMs = elapsed(), samples = {} }
  local tick = api.nvim_buf_get_changedtick(buf)
  local line = api.nvim_buf_get_lines(buf, 46, 47, false)[1]
  local revision
  for i, site in ipairs({ { 'context', '+=' }, { 'locate', 'at(' }, { 'context', 'sum(' } }) do
    local col = assert(line:find(site[2], 1, true))
    local params = { textDocument = { uri = vim.uri_from_bufnr(buf) }, position = { line = 46, character = col - 1 } }
    start = vim.uv.hrtime()
    local reply = client:request_sync('proofline/goals', params, 180000, buf)
    local lsp = elapsed()
    local r = assert(reply and reply.result, vim.inspect(reply))
    if i > 1 then assert(r.reused and r.driver == 'reused' and r.revision == revision, r.status) end
    revision = assert(r.revision)
    start = vim.uv.hrtime()
    local result = vim.system({ vim.fn.exepath('node'), 'bin/sidefang', site[1], 'src/main.rt:47:' .. col,
      '--crate', root }, { text = true }):wait(180000)
    local cli = elapsed()
    assert(result.code == 0, result.stdout .. result.stderr)
    local c = vim.json.decode(result.stdout)
    assert(c.status == 'reported' and c.proofState == 'generated' and not c.detached and not c.verified)
    for _, key in ipairs({ 'focus', 'owner', 'crate', 'detached', 'proofState' }) do
      assert(vim.deep_equal(c[key], r[key]), key)
    end
    assert(#c.goals == (i == 3 and 2 or 1))
    for _, goal in ipairs(c.goals) do
      local match = vim.tbl_filter(function(g) return g.name == goal.name end, r.goals)
      assert(#match == 1 and goal.proof and goal.source.anchor and goal.step)
      if site[1] == 'context' then assert(goal.facts and goal.given) end
      for key, value in pairs(goal) do assert(vim.deep_equal(match[1][key], value), key) end
    end
    assert(tick == api.nvim_buf_get_changedtick(buf) and not vim.bo[buf].modified)
    times.samples[i] = { query = site[1], focus = c.focus, cliMs = cli, lspMs = lsp }
  end
  print(vim.json.encode(times))
end
local ok, err = xpcall(run, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
