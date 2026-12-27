-- Declarations, uses outside calls, completion and rename previews with a live compiler driver.
local root = vim.fn.tempname()
local function check()
  vim.fn.mkdir(root .. '/src', 'p')
  root = vim.uv.fs_realpath(root)
  vim.fn.writefile({}, root .. '/BUILD.bazel')
  local lib = {
    'mod util;',
    'use crate::util::{helper, Item};',
    'pub const LIMIT: usize = 4;',
    'pub fn run(x: &Item) -> usize { helper(x) + LIMIT }',
    'pub fn pointer() -> fn(&Item) -> usize { crate::util::helper }',
    '#[macro_export] macro_rules! seven { () => { crate::seven() }; }',
    'pub fn seven() -> usize { 7 }',
    'pub fn use_seven() -> usize { crate::seven!() + seven() }',
  }
  local util = {
    '// 가 𝓁', 'pub struct Item { pub n: usize }', 'pub fn helper(x: &Item) -> usize { x.n }', 'pub mod inner { pub fn run() -> bool { true } }',
  }
  vim.fn.writefile(lib, root .. '/src/lib.rt')
  vim.fn.writefile(util, root .. '/src/util.rt')
  vim.cmd.edit(root .. '/src/util.rt')
  local other = vim.api.nvim_get_current_buf()
  vim.cmd.edit(root .. '/src/lib.rt')
  assert(vim.wait(10000, function()
    return #vim.lsp.get_clients({ bufnr = 0, name = 'rattle_lsp' }) > 0
  end))
  local client = vim.lsp.get_clients({ bufnr = 0, name = 'rattle_lsp' })[1]
  local seen
  vim.lsp.util.open_floating_preview = function(lines) seen = table.concat(lines, '\n') end
  local function run(command, during)
    seen = nil
    vim.cmd(command)
    if during then during() end
    assert(vim.wait(30000, function() return seen ~= nil end), command)
    print(command, seen)
    return seen
  end
  local function at(line, text, inner)
    local code = vim.api.nvim_buf_get_lines(0, line - 1, line, false)[1]
    local col = assert(code:find(text, 1, true)) + (inner and text:find(inner, 1, true) or 1) - 2
    vim.api.nvim_win_set_cursor(0, { line, col })
    return vim.lsp.util.make_position_params(0, client.offset_encoding)
  end
  local function request(method, params)
    local reply = client:request_sync('textDocument/' .. method, params, 5000, 0)
    assert(reply and not reply.err, vim.inspect(reply))
    return reply.result
  end
  local function lines_of(refs)
    local out = {}
    for _, it in ipairs(refs) do
      out[#out + 1] = vim.fs.basename(vim.uri_to_fname(it.uri)) .. ':' .. (it.range.start.line + 1)
    end
    table.sort(out)
    return table.concat(out, ' ')
  end
  local function references(params, declaration)
    params.context = { includeDeclaration = declaration }
    return lines_of(request('references', params))
  end

  local status = run('RattleCheck')
  assert(status:find('passed', 1, true), status)
  if status:find('driver has no name evidence', 1, true) then
    -- An older driver keeps its calls, and a rename has nothing to go by.
    at(4, 'helper(x)')
    assert(run('RattleRenamePreview assist'):find('no name evidence', 1, true))
    assert(#request('definition', at(4, 'helper(x)')) == 1)
    print('Older driver: checked calls only')
    return
  end

  -- A declaration, an import, a type and a function used as a value.
  assert(lines_of(request('definition', at(5, 'util::helper', 'helper'))) == 'util.rt:3')
  assert(lines_of(request('definition', at(2, 'helper'))) == 'util.rt:3')
  assert(lines_of(request('definition', at(4, '&Item', 'Item'))) == 'util.rt:2')
  assert(references(at(4, 'LIMIT'), true) == 'lib.rt:3 lib.rt:4')
  assert(references(at(3, 'LIMIT'), false) == 'lib.rt:4')
  assert(references(at(5, 'util::helper', 'helper'), true) == 'lib.rt:2 lib.rt:4 lib.rt:5 util.rt:3')
  -- `run` in `util::inner` has the same name.
  assert(references(at(4, 'run'), true) == 'lib.rt:4', references(at(4, 'run'), true))
  assert(request('hover', at(5, '&Item', 'Item')).contents.value == 'Rattle compiler · app::util::Item')
  -- A macro's rules have no identity, so nothing is offered for the name in them.
  assert(#request('definition', at(6, 'crate::seven', 'seven')) == 0)

  local function labels(params)
    local all = {}
    for _, it in ipairs(request('completion', params)) do all[it.label] = it.detail or '' end
    return all
  end
  local names = labels(at(4, 'helper(x)', 'elper'))
  assert(names.helper == 'Rattle compiler · app::util::helper', vim.inspect(names.helper))
  assert(names.inner == nil or not names.inner:find('compiler', 1, true))

  local function untouched()
    assert(vim.deep_equal(vim.api.nvim_buf_get_lines(0, 0, -1, false), lib) and not vim.bo.modified)
    assert(vim.deep_equal(vim.fn.readfile(root .. '/src/lib.rt'), lib))
    assert(vim.deep_equal(vim.fn.readfile(root .. '/src/util.rt'), util))
  end
  at(4, 'helper(x)')
  vim.api.nvim_buf_delete(other, { unload = true })
  assert(not vim.api.nvim_buf_is_loaded(other))
  local diff = run('RattleRenamePreview assist')
  assert(not vim.api.nvim_buf_is_loaded(other), 'a preview should not load unopened sources')
  assert(diff:find('Rechecked 4 edits', 1, true) and diff:find('+pub fn assist(x: &Item) -> usize { x.n }', 1, true)
    and diff:find('+use crate::util::{assist, Item};', 1, true), diff)
  untouched()
  at(7, 'seven')
  local refused = run('RattleRenamePreview eight')
  assert(refused:find('src/lib.rt:6  no compiler identity', 1, true), refused)
  at(4, 'usize')
  assert(run('RattleRenamePreview size'):find('No exact compiler identity', 1, true))
  at(4, 'run')
  assert(run('RattleRenamePreview helper'):find('new name in use', 1, true))
  untouched()

  -- Another file's unsaved text changes while the compiler works.
  vim.fn.bufload(other)
  assert(vim.wait(5000, function() return vim.lsp.buf_is_attached(other, client.id) end))
  local function edit_other(text)
    vim.api.nvim_buf_set_lines(other, 0, 1, false, { text })
    -- Requesting from the changed buffer flushes Neovim's debounced didChange.
    client:request('textDocument/hover', {
      textDocument = { uri = vim.uri_from_bufnr(other) }, position = { line = 1, character = 12 },
    }, function() end, other)
  end
  at(4, 'helper(x)')
  local notified
  local notify = vim.notify
  vim.notify = function(text) notified = text end
  seen = nil
  vim.cmd('RattleRenamePreview assist')
  edit_other('// changed')
  assert(vim.wait(30000, function() return seen or notified end))
  vim.notify = notify
  assert(not seen and notified:find('source changed', 1, true), vim.inspect({ seen, notified }))
  local params = at(4, 'helper(x)')
  params.name = 'assist'
  local answer
  client:request('proofline/rename', params, function(_, result) answer = result end, 0)
  edit_other('// again')
  assert(vim.wait(30000, function() return answer end))
  assert(#answer.edits == 0 and answer.status:find('Source changed', 1, true), vim.inspect(answer))

  -- The evidence went with the edit. A use that isn't a call falls back to the source index.
  local stale = request('hover', at(5, '&Item', 'Item'))
  assert(not stale.contents.value:find('Rattle compiler', 1, true), vim.inspect(stale))
  assert(run('RattleCheck'):find('names', 1, true))
  assert(request('hover', at(5, '&Item', 'Item')).contents.value:find('Rattle compiler', 1, true))
  -- So does a change on disk that no buffer shows.
  vim.fn.writefile({ 'fn unused() {}' }, root .. '/src/late.rt')
  assert(not request('hover', at(5, '&Item', 'Item')).contents.value:find('Rattle compiler', 1, true))
end
local ok, err = xpcall(check, debug.traceback)
vim.fn.delete(root, 'rf')
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
