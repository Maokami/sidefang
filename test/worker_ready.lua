-- Poll only the published revision. Keep startup outside the warm edit samples.
return function(result)
  local origin, state = result.origin, result.worker
  local params = vim.tbl_extend('force', origin.params, {
    remaining = true, cachedOnly = true, revision = result.revision,
  })
  local start = vim.uv.hrtime()
  while state == 'starting' and vim.uv.hrtime() - start < 125e9 do
    vim.wait(250)
    local response = origin.client:request_sync('proofline/goals', params, 5000, origin.buf)
    local reply = response and response.result
    assert(reply and reply.reused and reply.revision == result.revision
      and vim.deep_equal(reply.issues, result.issues), vim.inspect(response))
    state = reply.worker
  end
  assert(state == 'ready', 'Expected retained worker, got ' .. tostring(state))
  print(('Sidefang waited %.1f ms for worker readiness'):format((vim.uv.hrtime() - start) / 1e6))
end
