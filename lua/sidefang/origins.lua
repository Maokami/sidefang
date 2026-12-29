local api = vim.api
local M = {}

-- Read only the report the user selected. The provider's file names are data.
local function read(path)
  local info = vim.uv.fs_lstat(path)
  if not info or info.type ~= 'file' or info.size > 16 * 1024 * 1024 then return end
  local fd = vim.uv.fs_open(path, 'r', 0)
  if not fd then return end
  local data = vim.uv.fs_read(fd, info.size + 1, 0)
  vim.uv.fs_close(fd)
  if data and #data == info.size then return data end
end

local function label(item)
  local status = item.answered and 'answer supplied' or 'open'
  local text = ('%s · %s · %s · %s'):format(item['function'], item.goal, item.precision, status)
  return (text:gsub('%c', ' '))
end

function M.show(buf, client, args)
  if #args < 1 or #args > 4 then
    return vim.notify('Usage: RattleOrigins {report-file} [producer-sha256] [function goal]')
  end
  local report = read(vim.fn.fnamemodify(args[1], ':p'))
  if not report then return vim.notify('Sidefang · expected a regular report up to 16 MiB') end
  local win, tick = api.nvim_get_current_win(), api.nvim_buf_get_changedtick(buf)
  local cursor = api.nvim_win_get_cursor(win)
  local params = vim.lsp.util.make_position_params(win, client.offset_encoding)
  params.report = report
  if #args == 2 or #args == 4 then params.sha256 = args[2] end
  if #args >= 3 then params.key = { ['function'] = args[#args - 1], goal = args[#args] } end
  local request = (vim.b[buf].sidefang_origin_request or 0) + 1
  vim.b[buf].sidefang_origin_request = request
  local function current()
    return api.nvim_get_current_win() == win and api.nvim_get_current_buf() == buf
      and vim.b[buf].sidefang_origin_request == request and api.nvim_buf_get_changedtick(buf) == tick
      and vim.uri_from_bufnr(buf) == params.textDocument.uri and vim.deep_equal(api.nvim_win_get_cursor(win), cursor)
      and vim.lsp.buf_is_attached(buf, client.id)
  end
  local sent = client:request('sidefang/origins', params, function(err, result)
    if not current() then return end
    if err or not result or result.error then
      return vim.notify('Sidefang · ' .. (err and err.message or result and result.error or 'No response'))
    end
    if #result.goals == 0 then return vim.notify('Sidefang · draft origins · ' .. result.status) end
    local function inspect(item)
      if not item or not current() then return end
      local range = item.focus or item.source.range
      if params.key then
        vim.lsp.util.show_document({ uri = item.source.uri, range = range }, client.offset_encoding, { focus = true })
      end
      local p = range.start
      vim.lsp.util.open_floating_preview({
        'Foundation draft · no proof verdict',
        label(item),
        result.crate and ('Crate · ' .. result.crate) or 'Legacy report · no crate identity',
        ('%s · line %d · UTF-16 column %d'):format(result.status, p.line + 1, p.character + 1),
      }, 'plaintext', { focusable = false })
    end
    if #result.goals == 1 then return inspect(result.goals[1]) end
    vim.ui.select(result.goals, { prompt = 'Foundation draft · no proof verdict', format_item = label }, inspect)
  end)
  if not sent then vim.notify('Sidefang · could not request draft origins') end
end

return M
