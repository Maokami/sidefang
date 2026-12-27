-- Shows the edits of a rename that a clean compiler check accepted. It never changes a source buffer.
local M = {}

local function short(uri, root)
  local path = vim.uri_to_fname(uri)
  return root and vim.fs.relpath(root, path) or path
end

--- One diff per changed line. Several edits can fall on the same line.
function M.lines(reply, root)
  local out = { reply.status }
  for _, note in ipairs(reply.notes or {}) do out[#out + 1] = '  ' .. note end
  for _, block in ipairs(reply.blocks or {}) do
    local row = block.range.start.line
    out[#out + 1] = ('%s:%d  %s'):format(short(block.uri, root), row + 1, block.reason)
    out[#out + 1] = '    ' .. vim.trim(block.lineText)
  end
  for _, line in ipairs(reply.lines or {}) do
    local header = ('@@ %s:%d @@'):format(short(line.uri, root), line.row + 1)
    vim.list_extend(out, { header, '-' .. line.before, '+' .. line.after })
  end
  return out
end

function M.preview(buf, client, name)
  local params = vim.lsp.util.make_position_params(0, client.offset_encoding)
  params.name = name
  -- The preview is about every file of the crate, so an edit to any buffer makes it old.
  local function ticks()
    local all = {}
    for _, it in ipairs(vim.api.nvim_list_bufs()) do
      if vim.api.nvim_buf_is_loaded(it) and (vim.bo[it].filetype == 'rattle' or vim.bo[it].filetype == 'antt') then
        all[tostring(it)] = vim.api.nvim_buf_get_changedtick(it)
      end
    end
    return all
  end
  local before = ticks()
  client:request('proofline/rename', params, function(err, reply)
    if err then return vim.notify(err.message, vim.log.levels.ERROR) end
    if vim.api.nvim_get_current_buf() ~= buf then return end
    if not vim.deep_equal(before, ticks()) then return vim.notify('Sidefang · source changed, retry') end
    vim.lsp.util.open_floating_preview(M.lines(reply, client.config.root_dir), 'diff', { border = 'rounded' })
  end, buf)
end

return M
