local api = vim.api
local M = {}

local function publish(err, params, ctx)
  local client = vim.lsp.get_client_by_id(ctx.client_id)
  if err or not client or not params then return end
  for buf in pairs(client.attached_buffers) do
    if api.nvim_buf_is_loaded(buf) and vim.uri_from_bufnr(buf) == params.uri then
      if params.version == nil or params.version == vim.NIL then
        -- The Foundation worker currently omits the document version.
        for _, diagnostic in ipairs(params.diagnostics) do
          diagnostic.source = (diagnostic.source or 'AnTT') .. ' · unversioned'
        end
      elseif params.version ~= vim.lsp.util.buf_versions[buf] then return end
      vim.b[buf].sidefang_foundation_report = #params.diagnostics > 0
      return vim.lsp.diagnostic.on_publish_diagnostics(nil, params, ctx)
    end
  end
end

function M.attach(client, buf)
  local ns = vim.lsp.diagnostic.get_namespace(client.id)
  api.nvim_buf_attach(buf, false, {
    on_lines = function()
      if not client.attached_buffers[buf] then return true end
      if not vim.b[buf].sidefang_foundation_report then return end
      vim.b[buf].sidefang_foundation_report = false
      vim.schedule(function()
        if api.nvim_buf_is_loaded(buf) and not vim.b[buf].sidefang_foundation_report then
          vim.diagnostic.reset(ns, buf)
        end
      end)
    end,
  })
end

local function unavailable(reason)
  vim.notify('Sidefang · Foundation AnTT unavailable: ' .. reason, vim.log.levels.WARN)
  return {} -- A configured package must not silently switch checkers.
end

function M.resolve(path, marker)
  local settings = vim.g.sidefang_foundation_lsp
  local crate, proof = path:match('^(.*)/proofs/(.+%.antt)$')
  if not crate or not settings then return end
  local root = vim.fs.root(path, 'Rattle.json')
  if not root or marker and #marker >= #root then return end
  local real = vim.uv.fs_realpath(root)
  local commands = type(settings) == 'table' and settings[real]
  if not commands then return end
  local key = root == crate and '.' or vim.fs.relpath(root, crate)
  if type(commands) ~= 'table' or not key or not commands[key] then
    return unavailable('configure an explicit command for this crate')
  end
  if proof == 'Impls.antt' or proof:match('^Impls/') or proof == 'ForTests.antt' or proof:match('^ForTests/') then
    return unavailable('only ordinary crate proofs are supported')
  end
  if vim.fn.filereadable(root .. '/Rattle.json') ~= 1 or vim.fn.filereadable(path) ~= 1
    or vim.uv.fs_realpath(root .. '/Rattle.json') ~= real .. '/Rattle.json'
    or vim.uv.fs_realpath(path) ~= real .. path:sub(#root + 1) then
    return unavailable('open a saved proof with no symlinks inside the package')
  end
  local cmd = commands[key]
  if type(cmd) ~= 'table' or not vim.islist(cmd) or type(cmd[1]) ~= 'string'
    or not vim.iter(cmd):all(function(arg) return type(arg) == 'string' and not arg:find('%z') end)
    or cmd[1]:sub(1, 1) ~= '/' or vim.fn.executable(cmd[1]) ~= 1 then
    return unavailable('expected an argv list starting with an absolute executable path')
  end
  return {
    root = crate,
    cwd = real,
    cmd = cmd,
    handlers = { ['textDocument/publishDiagnostics'] = publish },
    on_exit = function(code, signal)
      if code ~= 0 and signal == 0 then
        vim.schedule(function()
          unavailable('server exited with code ' .. code .. '. Check the Linux compiler and proof kit. See '
            .. vim.lsp.log.get_filename())
        end)
      end
    end,
  }
end

return M
