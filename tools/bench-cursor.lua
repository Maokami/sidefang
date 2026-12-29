-- Time actual Neovim → stdio LSP replies, excluding panel drawing and debounce.
local api = vim.api
local function run()
  vim.cmd.edit(vim.fn.fnameescape(assert(vim.env.PROOFLINE_VEC) .. '/src/main.rt'))
  local buf = api.nvim_get_current_buf()
  assert(vim.wait(8000, function() return vim.fn.exists(':RattleGoals') == 2 end))
  local client = assert(vim.lsp.get_clients({ bufnr = buf, name = 'rattle_lsp' })[1])
  local line = api.nvim_buf_get_lines(buf, 46, 47, false)[1]
  local sites = {
    { '+=', { 'overflow_add-total' } },
    { 'at(', { 'at-requires' } },
    { 'sum(', { 'sum-requires', 'sum-smaller' } },
  }
  local function query(site, warm)
    local params = {
      textDocument = { uri = vim.uri_from_bufnr(buf) },
      position = { line = 46, character = assert(line:find(site[1], 1, true)) - 1 },
    }
    local start = vim.uv.hrtime()
    local reply = client:request_sync('proofline/goals', params, 120000, buf)
    local elapsed = (vim.uv.hrtime() - start) / 1e6
    assert(reply and reply.result, vim.inspect(reply))
    local r = reply.result
    assert(r.proofState == 'generated' and not r.detached, r.status)
    assert(vim.deep_equal(r.focus, site[2]), vim.inspect(r.focus))
    if warm then assert(r.driver == 'reused' and r.reused, r.status) end
    assert(#r.goals == 4 and r.goals[4].proof.range.start.line == 69)
    return elapsed
  end
  local cold = query(sites[1], false)
  local ms = {}
  for i = 1, 60 do ms[i] = query(sites[1 + i % #sites], true) end
  table.sort(ms)
  print(vim.json.encode({
    sample = 'vec/app', firstMs = cold, warm = #ms,
    medianMs = (ms[30] + ms[31]) / 2, p95Ms = ms[57], maxMs = ms[60],
  }))
end
local ok, err = xpcall(run, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
