local api = vim.api
local dir = vim.fn.tempname()
local function check()
  vim.env.SIDEFANG_DRIVER, vim.env.SIDEFANG_TOOLCHAIN = '', ''
  local root = assert(vim.env.PROOFLINE_VEC)
  vim.fn.mkdir(dir, 'p')
  local report = dir .. '/origins.json'
  local function obligation(name, first, last, start, stop)
    return {
      ['function'] = 'impl-Node-sum', goal = name, answered = true, precision = 'operation',
      span = { file = 'src/main.rt', start = first, ['end'] = last },
      focus = { start = start, ['end'] = stop },
    }
  end
  local items = {
    obligation('at-requires', 1092, 1115, 1106, 1108),
    obligation('sum-requires', 1092, 1121, 1116, 1119),
    obligation('sum-smaller', 1092, 1121, 1116, 1119),
    obligation('overflow_add-total', 1083, 1121, 1089, 1091),
  }
  vim.fn.writefile({ vim.json.encode({ format = 1, obligations = items }) }, report)
  vim.cmd.edit(vim.fn.fnameescape(root .. '/src/main.rt'))
  local buf = api.nvim_get_current_buf()
  assert(vim.wait(5000, function() return vim.fn.exists(':RattleOrigins') == 2 end), 'command missing')
  local hash = '13d9cbb427a7a59290b6ef7af75e2bb391f6365384e041b1f4c7df60ad90958f'
  local command = 'RattleOrigins ' .. vim.fn.fnameescape(report) .. ' ' .. hash
  local choices, choose, message, lines
  vim.notify = function(text) message = text end
  vim.ui.select = function(list, opts, callback)
    choices = vim.tbl_map(opts.format_item, list)
    choose = function() callback(list[1]) end
  end
  vim.lsp.util.open_floating_preview = function(content) lines = table.concat(content, '\n') end
  local function wait(test)
    assert(vim.wait(6000, test), vim.inspect({ choices, message, lines }))
  end
  api.nvim_win_set_cursor(0, { 47, 18 })
  vim.cmd(command)
  wait(function() return lines and lines:find('overflow_add-total', 1, true) end)
  assert(lines:find('no proof verdict', 1, true) and lines:find('answer supplied', 1, true))
  api.nvim_win_set_cursor(0, { 47, 48 })
  vim.cmd(command)
  wait(function() return choices end)
  assert(#choices == 2 and choices[1]:find('sum-requires', 1, true) and choices[2]:find('sum-smaller', 1, true))
  api.nvim_win_set_cursor(0, { 42, 0 })
  lines = nil
  choose()
  assert(not lines, 'stale picker opened a preview')
  assert(api.nvim_win_get_cursor(0)[1] == 42, 'stale picker moved the cursor')
  vim.cmd(command .. ' impl-Node-sum sum-smaller')
  wait(function() return vim.deep_equal(api.nvim_win_get_cursor(0), { 47, 45 }) end)
  assert(not vim.bo[buf].modified)
  -- Updated #820 draft. A function-wide goal deliberately stops before its contracts and body.
  local function write_manifest(crate)
    local function_goal = { ['function'] = 'impl-Node-sum', goal = 'returns', answered = false,
      precision = 'function', span = { file = 'src/main.rt', start = 842, ['end'] = 861 } }
    vim.fn.writefile({ vim.json.encode({ format = 1, crate = crate, files = {
      { file = 'src/main.rt', sha256 = hash } }, obligations = { function_goal, items[4] } }) }, report)
  end
  local manifest = 'RattleOrigins ' .. vim.fn.fnameescape(report)
  write_manifest('app')
  lines, message = nil, nil
  vim.cmd(manifest .. ' impl-Node-sum returns')
  wait(function() return lines and lines:find('function · open', 1, true) end)
  assert(lines:find('Crate · app', 1, true) and api.nvim_win_get_cursor(0)[1] == 40)
  api.nvim_win_set_cursor(0, { 44, 10 })
  lines = nil
  vim.cmd(manifest)
  wait(function() return message and message:find('none', 1, true) end)
  assert(not lines)
  write_manifest('wrong')
  message = nil
  vim.cmd(manifest)
  wait(function() return message and message:find('Invalid', 1, true) end)
  write_manifest('app')
  api.nvim_win_set_cursor(0, { 47, 18 })
  command = manifest
  api.nvim_buf_set_lines(buf, 0, 0, false, { '// changed' })
  message, lines = nil, nil
  vim.cmd(command .. ' impl-Node-sum sum-smaller')
  wait(function() return message and message:find('stale', 1, true) end)
  assert(not lines and api.nvim_win_get_cursor(0)[1] == 48)
  vim.fn.writefile({ '{' }, report)
  message = nil
  vim.cmd(command)
  wait(function() return message and message:find('Invalid', 1, true) end)
  assert(not lines)
  print('Sidefang draft origin cursor, multiple goals, reverse lookup and stale input checks passed')
end
local ok, err = xpcall(check, debug.traceback)
vim.fn.delete(dir, 'rf')
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
