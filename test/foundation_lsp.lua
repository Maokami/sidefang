-- A real stdio client and mock server. No compiler or proof kit required.
local api = vim.api
local tmp = vim.fn.tempname() .. ' Foundation'
local function file(name)
  local path = tmp .. '/' .. name
  vim.fn.mkdir(vim.fs.dirname(path), 'p')
  vim.fn.writefile({ 'test' }, path)
  return path
end

local function check()
  local proof = file('crates/app/proofs/Lib.antt')
  file('Rattle.json')
  local root = vim.uv.fs_realpath(tmp)
  local resolve = require('sidefang.foundation').resolve
  local server = [[
    const {createRequire} = require('node:module')
    const {createConnection} = createRequire(process.argv[1])('vscode-languageserver/node')
    const conn = createConnection(process.stdin, process.stdout)
    conn.onInitialize(() => ({capabilities: {textDocumentSync: 1}}))
    function send({uri}, version, message) {
      const start = {line: 0, character: 0}
      const diagnostics = [{range: {start, end: start}, message, source: 'antt'}]
      conn.sendDiagnostics({uri, version, diagnostics})
    }
    conn.onDidOpenTextDocument(({textDocument: doc}) => {
      send(doc, undefined, '⊢ hole in ' + process.cwd())
    })
    conn.onDidChangeTextDocument(({textDocument: doc, contentChanges}) => {
      if (contentChanges[0].text.startsWith('pause')) return
      send(doc, doc.version, 'current')
      send(doc, doc.version - 1, 'stale')
      send(doc, doc.version + 1, 'future')
      send({uri: doc.uri + '.other'}, undefined, 'other file')
      conn.sendNotification('fixture/done', {})
    })
    conn.listen()
  ]]
  local cmd = { vim.fn.exepath('node'), '-e', server, vim.fn.getcwd() .. '/package.json' }
  assert(not resolve(proof))
  vim.g.sidefang_foundation_lsp = { [root] = { ['crates/app'] = cmd, ['.'] = { 'cargo' } } }
  local warnings = {}
  local notify = vim.notify
  vim.notify = function(message) warnings[#warnings + 1] = message end
  assert(not resolve(file('crates/app/specs/Lib.antt')))
  assert(not resolve(proof, tmp) and not resolve(proof, tmp .. '/crates/app'))
  assert(not resolve(file('proofs/Lib.antt')).cmd) -- relative executable
  assert(not resolve(file('crates/app/proofs/Impls.antt')).cmd)
  assert(not resolve(file('crates/app/proofs/ForTests/Lib.antt')).cmd)
  assert(not resolve(file('another/proofs/Lib.antt')).cmd)
  local link = tmp .. '/crates/app/proofs/Link.antt'
  assert(vim.uv.fs_symlink(proof, link))
  assert(not resolve(link).cmd)
  file('other/Rattle.json')
  assert(not resolve(file('other/proofs/Lib.antt')))
  vim.notify = notify
  assert(#warnings == 5)
  vim.cmd.edit(vim.fn.fnameescape(proof))
  local buf = api.nvim_get_current_buf()
  local function clients(name) return vim.lsp.get_clients({ bufnr = buf, name = name }) end
  local function first() return vim.diagnostic.get(buf)[1] or {} end
  assert(vim.wait(5000, function() return first().message and #clients('antt_symbols') > 0 end))
  local client = assert(clients('antt')[1])
  assert(vim.uv.fs_realpath(client.config.root_dir) == root .. '/crates/app' and #clients('rattle_lsp') == 0)
  assert(first().source == 'antt · unversioned' and first().message == '⊢ hole in ' .. root)
  local commands = api.nvim_buf_get_commands(buf, {})
  assert(commands.RattleInfo and not commands.RattleVerify and not commands.RattleTry and not commands.RattleGoals)
  vim.cmd.RattleInfo()
  local panel = require('sidefang.info').panel()
  local function body() return table.concat(api.nvim_buf_get_lines(panel.buf, 0, -1, false), '\n') end
  assert(body():find('unversioned') and body():find('⊢ hole'), body())
  api.nvim_buf_set_lines(buf, 0, -1, false, { 'pause' })
  assert(vim.wait(2000, function() return not first().message and not body():find('⊢ hole') end))
  local done = false
  client.handlers['fixture/done'] = function() done = true end
  api.nvim_buf_set_lines(buf, 0, -1, false, { 'updated' })
  assert(vim.wait(2000, function() return done end))
  assert(first().message == 'current' and first().source == 'antt')
  assert(vim.wait(2000, function() return body():find('current') and not body():find('unversioned') end))
  assert(vim.fn.bufnr(proof .. '.other') == -1)
  print('Foundation AnTT routing and diagnostics passed')
end

local ok, err = xpcall(check, debug.traceback)
vim.fn.delete(tmp, 'rf')
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
