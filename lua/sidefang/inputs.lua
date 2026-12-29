local api = vim.api

-- Another proof buffer may change while its didChange is still queued.
return function(client)
  local stamps = {}
  for other in pairs(client.attached_buffers or {}) do
    if api.nvim_buf_is_loaded(other) then
      stamps[other] = { vim.uri_from_bufnr(other), api.nvim_buf_get_changedtick(other) }
    end
  end
  return stamps
end
