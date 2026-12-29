local api = vim.api
local function check()
  local path = assert(vim.env.RATTLE_ROOT) .. '/rattle/tests/programs/vec/app/src/main.rt'
  vim.cmd.edit(vim.fn.fnameescape(path))
  assert(vim.wait(5000, function() return vim.fn.exists(':RattleGoals') == 2 end))
  local source = api.nvim_get_current_win()
  local function move(line, column)
    api.nvim_win_set_cursor(0, { line, column or 18 })
    vim.cmd.doautocmd('CursorMoved')
  end
  move(47)
  vim.cmd.RattleGoals()
  local panel
  for _, win in ipairs(api.nvim_tabpage_list_wins(0)) do
    if vim.bo[api.nvim_win_get_buf(win)].filetype == 'sidefang' then panel = win end
  end
  assert(panel)
  local function contents()
    return table.concat(api.nvim_buf_get_lines(api.nvim_win_get_buf(panel), 0, -1, false), '\n')
  end
  local function find(text)
    return contents():find(text, 1, true)
  end
  local function await(text, timeout)
    assert(vim.wait(timeout or 5000, function() return find(text) ~= nil end), contents())
  end
  assert(find('Generated goals') and find('Checking line 47'))
  local trial = assert(api.nvim_get_namespaces()['sidefang.trial'])
  local function operation()
    local ns = assert(api.nvim_get_namespaces()['sidefang.operation'])
    local marks = api.nvim_buf_get_extmarks(api.nvim_win_get_buf(source), ns, 0, -1, {details=true})
    return marks[1]
  end
  local function signs()
    local marks = api.nvim_buf_get_extmarks(api.nvim_win_get_buf(source), trial, 0, -1, { details = true })
    local by_line = {}
    for _, m in ipairs(marks) do by_line[m[2] + 1] = m[4].sign_hl_group end
    return by_line
  end
  assert(vim.wait(5000, function() return signs()[47] == 'SidefangPending' end), contents())
  local pending = signs()
  assert(not pending[39] and not pending[52])
  for i = 40, 51 do assert(pending[i] == 'SidefangPending', i) end
  await('⊢ (loop-index.total + sum.result) < (2 ^ 8)', 120000)
  assert(signs()[47] == 'SidefangGenerated' and not signs()[40])
  assert(not find('▶ overflow_add-total') and find('▸ Related source ('), contents())
  local state = require('sidefang.info').panel().result
  assert(state.proofState == 'generated' and state.ownerOrdinal > 0)
  assert(find('Crate · no current check') and not find('snapshot '), contents())
  local marker = assert(operation(), contents())
  assert(marker[2] == 46 and marker[4].virt_text[1][1]:find('1 generated'), vim.inspect(marker))
  assert(marker[4].end_col > marker[3] and marker[4].hl_group == 'Underlined')
  await('Source references')
  assert(contents():find('▾ overflow_add%-total +4 / 4') and find('▾ overflow_add-total') < find('▸ at-requires'))
  assert(find('known.at-sum-requires') and find('known.requires') and find('known.sum.ensures.value'))
  assert(find('by field name') and find('sum : { result : ℕ') and find('requires : ⟦specs.sum'), contents())
  assert(contents():find('with_this_child%s+helper candidate') and find('omega only ('))
  assert(find('v verify crate') and find('▸ sum-requires') and find('▸ sum-smaller'))
  -- Feed the same concrete compiler fact to the server twice. Crossing
  -- function owners must withdraw even a byte-identical assumption.
  local result = require('sidefang.info').panel().result
  local term = assert(result.goals[1].facts[1])
  local buf = api.nvim_win_get_buf(source)
  local client = assert(vim.lsp.get_clients({ bufnr = buf, name = 'rattle_lsp' })[1])
  local function compare(owner)
    local response = assert(client:request_sync('proofline/compare', {
      base = { owner = result.owner, facts = { term, term }, given = {} },
      selected = { owner = owner, facts = { term }, given = {} },
    }, 5000, buf))
    assert(not response.err, vim.inspect(response.err))
    return response.result.facts
  end
  local same = compare(result.owner)
  assert(vim.deep_equal(same.common, { term }) and vim.deep_equal(same.removed, { term }))
  local other = compare('impl Other::sum')
  assert(#other.common == 0 and vim.deep_equal(other.removed, { term, term })
    and vim.deep_equal(other.added, { term }))
  local function press(key, label)
    if label then
      local start = assert(find(label), label)
      local _, count = contents():sub(1, start):gsub('\n', '')
      api.nvim_win_set_cursor(panel, { count + 1, 0 })
    end
    api.nvim_feedkeys(vim.keycode(key), 'x', false)
    assert(vim.wait(3000, function() return not find('Comparing…') end), contents())
  end
  api.nvim_set_current_win(panel)
  local select, input = vim.ui.select, vim.ui.input
  local function picker(key)
    local choices
    vim.ui.select = function(items, opts, choose)
      choices = { items = items, choose = choose, format = opts.format_item }
    end
    press(key)
    assert(vim.wait(3000, function() return choices ~= nil end), key .. ': ' .. contents())
    vim.ui.select = select
    return choices
  end
  press('<CR>', '▸ Check details')
  assert(find('Typed driver responded') or find('Typed result · cached or shared'))
  assert(find('snapshot ' .. state.revision) and find('step overflow_add-total · column 19'), contents())
  press('<CR>', '▸ Related source (')
  assert(find('▶ overflow_add-total') and find('Show that the sum fits') and find('PROOF'), contents())
  press('<CR>', '▾ Related source (')
  assert(not find('▶ overflow_add-total'))
  press('D')
  await('Dependencies · source candidates')
  await('▸ with_this_child')
  assert(not find('sum_from-next') and find('known.requires') and find('known.sum.ensures.value'), contents())
  press('<Space>', '▸ with_this_child')
  await('sum_from-next')
  assert(find('known.loop-index.invariant') and find('Invariants.antt:28'), contents())
  press('<Space>', '▾ with_this_child')
  assert(not find('sum_from-next'), contents())
  press('D')
  assert(not find('Dependencies · source candidates'))
  press('v')
  assert(find('Checking crate theorem'), contents())
  await('Crate theorem current · under dependency contracts', 310000)
  assert(find('this trial gives no proof verdict') and find('no executable verdict'), contents())
  local refs = picker('r')
  local projection = vim.tbl_filter(function(x) return x.label == 'known.sum.ensures.value' end, refs.items)
  assert(#projection == 1 and refs.format(projection[1]):find('Nodes.antt:70', 1, true))
  local candidates = picker('s')
  assert(vim.tbl_contains(vim.tbl_map(function(x) return x.label end, candidates.items), 'with_this_child'))
  vim.ui.input = function(_, done) done('with_this_child') end
  assert(picker('S').items[1].label == 'with_this_child')
  vim.ui.input = function(_, done) done('type: Node → ℕ') end
  assert(picker('S').items[1].label == 'sum')
  vim.ui.input = function(_, done) done('conclusion: _ ≡ sum _') end
  assert(vim.tbl_contains(vim.tbl_map(function(x) return x.label end, picker('S').items), 'with_this_child'))
  vim.ui.input = input
  local timeline = picker('t')
  local function entry(name)
    for _, row in ipairs(timeline.items) do if row.name == name then return row end end
    error(name)
  end
  assert(entry('overflow_add-total').facts == 13 and entry('sum-requires').facts == 12)
  assert(timeline.format(entry('overflow_add-total')):find('+sum', 1, true))
  assert(entry('returns').line == 50 and entry('overflow_add-index').line == 48)
  timeline.choose(entry('sum-requires'))
  assert(contents():find('▾ sum%-requires +2 / 4'))
  local function on_word(word)
    for i, line in ipairs(api.nvim_buf_get_lines(api.nvim_win_get_buf(panel), 0, -1, false)) do
      local col = line:find(word, 1, true)
      if col then api.nvim_win_set_cursor(panel, { i, col - 1 }); return end
    end
    error(word)
  end
  on_word('specs.sum')
  local defs = picker('gd')
  assert(defs.format(defs.items[1]):find('Node → ℕ', 1, true))
  on_word('at.result')
  local preview, shown = vim.lsp.util.open_floating_preview, nil
  vim.lsp.util.open_floating_preview = function(lines) shown = table.concat(lines, ' ') end
  press('K')
  vim.lsp.util.open_floating_preview = preview
  assert(shown and shown:find('at : { result', 1, true), shown)
  timeline.choose(entry('overflow_add-total'))
  assert(find('▾ overflow_add-total'))
  press('d')
  assert(find('Base · overflow_add-total') and find('Selected · at-requires'))
  assert(find('− Base only (2)') and find('Common (11)'))
  press(']g')
  assert(find('Selected · sum-requires') and find('− Base only (1)'))
  assert(find('sum : { result : ℕ') and not find('args : { self'))
  press('<CR>', 'Common (12)')
  assert(find('args : { self'))
  press('d')
  assert(not find('Base ·') and find('▾ sum-requires'))
  press('d')
  press(']g')
  assert(find('Base · sum-requires') and find('Selected · overflow_add-total'))
  assert(find('+ Selected only (1)') and not find('− Base only'))
  press('d')
  press('<CR>', 'Given (')
  assert(find('▾ Given') and find('given loop-index-measure'))
  press('<CR>', 'Assumptions (')
  assert(find('args : { self') and find('sum : { result : ℕ'))
  press('<CR>', 'requires :')
  assert(find('requires : ⟦specs.sum self.now < 256⟧ where self = args.self'))
  press(']g')
  assert(find('▾ at-requires') and not find('⊢ (loop-index.total'))
  press('[g')
  assert(find('▾ overflow_add-total'))
  press('<CR>', '▸ sum-smaller')
  assert(find('▾ sum-smaller') and find('⊢ (impl-Node-sum-total_if'))
  press('<CR>')
  assert(not find('⊢ '))
  timeline = picker('t')
  timeline.choose(entry('overflow_add-index'))
  await('▾ overflow_add-index')
  assert(find('reused') and vim.fn.line('.') == 48)
  assert(find('Crate theorem current · under dependency contracts'), contents())
  move(47)
  await('▾ overflow_add-total')
  api.nvim_set_current_win(panel)
  press('<CR>', '▸ sum-requires')
  press('d')
  assert(find('Base · sum-requires'))
  api.nvim_set_current_win(source)
  move(47, api.nvim_get_current_line():find('at(', 1, true) - 1)
  await('▾ at-requires')
  assert(contents():find('▾ at%-requires +1 / 4'))
  assert(not find('Base: '))
  move(47)
  await('▾ overflow_add-total')
  vim.cmd.RattlePin()
  move(55, 5)
  vim.cmd.RattlePrevGoal()
  assert(vim.fn.line('.') == 55, 'jumped back to the pinned function')
  move(33, 8)
  vim.cmd.RattleNextGoal()
  assert(vim.fn.line('.') == 33, 'jumped ahead to the pinned function')
  move(48)
  vim.wait(200)
  assert(find('▾ overflow_add-total'))
  vim.cmd.RattlePin()
  await('⊢ (loop-index.index + 1) < (address_space target)')
  assert(not find('overflow_add-total'))
  api.nvim_feedkeys((vim.g.maplocalleader or '\\') .. ']', 'x', false)
  assert(vim.fn.line('.') == 50)
  vim.cmd.doautocmd('CursorMoved')
  await('▾ returns')
  api.nvim_set_current_win(panel)
  press('<CR>', 'Assumptions (')
  assert(find('loop-index-test') and not find('sum : { result : ℕ') and not find('overflow_add-index'))
  api.nvim_set_current_win(source)
  vim.cmd.RattlePrevGoal()
  assert(vim.fn.line('.') == 48)
  move(47)
  vim.cmd('RattleGoals!')
  assert(find('Remaining goals') and find('Checking line 47'))
  assert(vim.wait(120000, function() return not find('Checking line') end), contents())
  assert(operation()[4].virt_text[1][1]:find('none reported with answers'), contents())
  assert(find('Remaining goals') and find('No goals reported') and find('▾ Related source (')
    and not find('▾ overflow_add-total'), contents())
  vim.cmd.RattleGoals()
  await('▾ overflow_add-total')
  api.nvim_set_current_win(panel)
  local jump = picker('r')
  for _, item in ipairs(jump.items) do
    if item.label == 'known.sum.ensures.value' then jump.choose(item); break end
  end
  assert(vim.fn.expand('%:t') == 'Nodes.antt' and vim.fn.line('.') == 70)
  assert(api.nvim_get_current_line():sub(vim.fn.col('.')):match('^known%.sum%.ensures%.value'))
  api.nvim_win_close(panel, true)
  api.nvim_win_set_buf(source, vim.fn.bufnr(path))
  move(47)
  assert(not api.nvim_win_is_valid(panel) and not next(signs()) and not operation())
  vim.cmd.RattleInfo()
  panel = vim.fn.win_getid(vim.fn.winnr('l'))
  await('▶ overflow_add-total')
  assert(not find('Remaining goals') and not find('Generated goals'))
  print('Sidefang compiler goals, scoped assumptions, pin and follow passed')
end
local ok, err = xpcall(check, debug.traceback)
if not ok then print(err); vim.cmd('cquit!') end
vim.cmd('qa!')
