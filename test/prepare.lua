-- Keep explicit preparation outside the timer for the first panel request.
return function(buf)
  local clients = vim.lsp.get_clients({ bufnr = buf, name = 'rattle_lsp' })
  assert(#clients == 1 and vim.fn.exists(':RattlePrepare') == 2)
  local function request()
    local params = { textDocument = { uri = vim.uri_from_bufnr(buf) } }
    local response = clients[1]:request_sync('proofline/prepare', params, 135000, buf)
    local reply = response and response.result
    assert(reply and reply.prepared and not reply.verified and not reply.proofState, vim.inspect(response))
    return reply
  end
  local start = vim.uv.hrtime()
  local first = request()
  assert(not first.reused and first.dependencies > 0)
  print(vim.json.encode({ name = 'prepare', ms = (vim.uv.hrtime() - start) / 1e6, dependencies = first.dependencies }))
  assert(request().reused)
end
