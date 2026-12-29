local api = vim.api
local root = vim.fn.tempname()
local function check()
  vim.env.SIDEFANG_DRIVER, vim.env.SIDEFANG_TOOLCHAIN, vim.env.SIDEFANG_WORKSPACE = '', '', root
  vim.fn.mkdir(root .. '/src', 'p')
  vim.fn.mkdir(root .. '/proofs', 'p')
  vim.fn.writefile({ 'rattle_library(name = "pkg")' }, root .. '/BUILD')
  vim.fn.writefile({ 'pub fn foo() {}' }, root .. '/src/lib.rt')
  local file = root .. '/proofs/A.antt'
  vim.fn.writefile({ 'pub foo : foo-needs', 'foo = record { result = λ 𝓁. ?first; }' }, file)
  vim.cmd.edit(vim.fn.fnameescape(root .. '/src/lib.rt'))
  local source = api.nvim_get_current_buf()
  assert(vim.wait(5000, function() return vim.fn.exists(':RattleDashboard') == 2 end))
  local observed = {}
  local progress = require('sidefang.progress')
  local observe = progress.observe
  progress.observe = function(client, result)
    table.insert(observed, result.revision)
    return observe(client, result)
  end
  local select, notice
  vim.notify = function(text) notice = text end
  vim.ui.select = function(rows, opts, done)
    assert(opts.prompt:find('no verdict'))
    assert(opts.format_item(rows[1]):find('Possible hole'))
    select = function() done(rows[1]) end
  end
  vim.cmd.RattleDashboard()
  assert(vim.wait(5000, function() return select ~= nil end))
  vim.fn.writefile({ 'p = ?peer' }, root .. '/proofs/B.antt')
  select()
  assert(vim.wait(5000, function() return notice and notice:find('inputs changed') end), notice)
  assert(api.nvim_get_current_buf() == source)
  assert(observed[2] > observed[1], 'dashboard did not retire the prior proof revision')
  select = nil
  vim.cmd.RattleDashboard()
  assert(vim.wait(5000, function() return select ~= nil end))
  select()
  assert(vim.wait(5000, function() return api.nvim_get_current_buf() ~= source end), notice)
  assert(vim.fn.expand('%:t') == 'A.antt' and vim.fn.getline('.'):sub(vim.fn.col('.')):match('^%?first'))
  assert(vim.wait(5000, function() return vim.fn.exists(':RattleProofDiff') == 2 end))
  assert(not vim.bo.modified)
end
local ok, err = xpcall(check, debug.traceback)
vim.fn.delete(root, 'rf')
if not ok then print(err) vim.cmd('cquit 1') end
print('Sidefang proof inventory and cross-buffer freshness passed')
vim.cmd('qa!')
