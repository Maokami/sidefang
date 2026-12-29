local M = {}
local api = vim.api
local kinds = { reported = 'Reported hole', source = 'Possible hole', unlinked = 'Owner unresolved',
  unread = 'Fields unresolved', answer = 'Answer source' }

function M.show(buf, client)
  local win, tick = api.nvim_get_current_win(), api.nvim_buf_get_changedtick(buf)
  local params = { textDocument = vim.lsp.util.make_text_document_params(buf) }
  local function current()
    return api.nvim_win_is_valid(win) and api.nvim_win_get_buf(win) == buf
      and api.nvim_buf_get_changedtick(buf) == tick and vim.lsp.buf_is_attached(buf, client.id)
  end
  local function request(done)
    client:request('proofline/dashboard', params, function(err, view)
      if err then return vim.notify(err.message, vim.log.levels.WARN) end
      if current() and view and require('sidefang.progress').observe(client, view) then done(view) end
    end, buf)
  end
  request(function(view)
    local c = view.counts
    local title = ('Proofs · %d reported · %d possible · %d unresolved · %d answers · no verdict')
      :format(c.reported, c.source, c.unlinked + c.unread, c.answer)
    if #view.rows == 0 then return vim.notify(title) end
    if view.truncated then title = title .. ' · first ' .. #view.rows end
    vim.ui.select(view.rows, {
      prompt = title,
      format_item = function(row)
        return ('%-18s %s  ·  %s:%d'):format(kinds[row.kind], row.name, row.file, row.range.start.line + 1)
      end,
    }, function(row)
      if not row or not current() then return end
      request(function(next_view)
        if next_view.revision ~= view.revision or not vim.tbl_contains(next_view.rows, function(x) return vim.deep_equal(x, row) end, { predicate = true }) then
          return vim.notify('Proof inputs changed · reopen :RattleDashboard', vim.log.levels.WARN)
        end
        if api.nvim_get_current_win() ~= win then return end
        local where = { uri = vim.uri_from_fname(vim.fs.joinpath(client.root_dir, row.file)), range = row.range }
        vim.lsp.util.show_document(where, client.offset_encoding, { focus = true })
      end)
    end)
  end)
end
return M
