-- Shows the edits of a rename that a clean compiler check accepted. It never changes a source buffer.
local M = {}

local function line_of(uri, row)
  local buf = vim.uri_to_bufnr(uri)
  vim.fn.bufload(buf)
  return vim.api.nvim_buf_get_lines(buf, row, row + 1, false)[1] or ''
end

local function short(uri, root)
  local path = vim.uri_to_fname(uri)
  return root and vim.fs.relpath(root, path) or path
end

--- One diff per changed line. Several edits can fall on the same line.
function M.lines(reply, root, encoding)
  local out = { reply.status }
  for _, note in ipairs(reply.notes or {}) do out[#out + 1] = '  ' .. note end
  for _, block in ipairs(reply.blocks or {}) do
    local row = block.range.start.line
    out[#out + 1] = ('%s:%d  %s'):format(short(block.uri, root), row + 1, block.reason)
    out[#out + 1] = '    ' .. vim.trim(line_of(block.uri, row))
  end
  local groups, order = {}, {}
  for _, edit in ipairs(reply.edits) do
    local key = edit.uri .. '\n' .. edit.range.start.line
    if not groups[key] then
      groups[key] = {}
      order[#order + 1] = key
    end
    table.insert(groups[key], edit)
  end
  for _, key in ipairs(order) do
    local edits = groups[key]
    table.sort(edits, function(a, b) return a.range.start.character > b.range.start.character end)
    local row = edits[1].range.start.line
    local old = line_of(edits[1].uri, row)
    local new = old
    for _, edit in ipairs(edits) do
      local from = vim.str_byteindex(old, encoding, edit.range.start.character)
      local to = vim.str_byteindex(old, encoding, edit.range['end'].character)
      new = new:sub(1, from) .. edit.newText .. new:sub(to + 1)
    end
    vim.list_extend(out, { ('@@ %s:%d @@'):format(short(edits[1].uri, root), row + 1), '-' .. old, '+' .. new })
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
    vim.lsp.util.open_floating_preview(M.lines(reply, client.config.root_dir, client.offset_encoding), 'diff', { border = 'rounded' })
  end, buf)
end

return M
