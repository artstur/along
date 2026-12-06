const goals = {
  health: '每周运动 120 分钟',
  finance: '三个月存下 ¥10,000 应急金',
  long: '一个用于验证窄屏布局的特别长目标名称',
};

const shell = document.querySelector('#demo-app');
const goalSwitch = document.querySelector('#goal-switch');
const goalConversation = document.querySelector('#goal-conversation');
const newGoalEmpty = document.querySelector('#new-goal-empty');
const goalTitle = document.querySelector('#goal-title');
const menu = document.querySelector('[data-goal-menu]');
const menuTrigger = document.querySelector('#demo-goal-select');
const menuOptions = document.querySelector('#demo-goal-options');
const options = [...document.querySelectorAll('.goal-option')];
const form = document.querySelector('#demo-form');
const input = form.elements.message;
const send = form.querySelector('.agent-send');
const toast = document.querySelector('#toast');
let mode = 'goal';
let currentGoal = 'health';
let toastTimer;

function showToast(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add('show');
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
}

function closeMenu({ restoreFocus = false } = {}) {
  menuOptions.hidden = true;
  menuTrigger.setAttribute('aria-expanded', 'false');
  options.forEach(option => { option.tabIndex = -1; });
  if (restoreFocus) menuTrigger.focus();
}

function openMenu() {
  menuOptions.hidden = false;
  menuTrigger.setAttribute('aria-expanded', 'true');
  options.forEach(option => { option.tabIndex = 0; });
}

function selectGoal(goalId) {
  currentGoal = goalId;
  const title = goals[goalId];
  goalTitle.textContent = title;
  menuTrigger.querySelector('span').textContent = title;
  menuTrigger.setAttribute('aria-label', `切换目标：${title}`);
  options.forEach(option => option.setAttribute('aria-checked', String(option.dataset.goal === goalId)));
  closeMenu({ restoreFocus: true });
}

menuTrigger.addEventListener('click', () => {
  if (menuOptions.hidden) openMenu();
  else closeMenu();
});
menuTrigger.addEventListener('keydown', event => {
  if (event.key !== 'ArrowDown') return;
  event.preventDefault();
  openMenu();
  (options.find(option => option.getAttribute('aria-checked') === 'true') ?? options[0]).focus();
});
options.forEach((option, index) => {
  option.addEventListener('click', () => selectGoal(option.dataset.goal));
  option.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu({ restoreFocus: true });
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      options[(index + direction + options.length) % options.length].focus();
    }
  });
});
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) closeMenu();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !menuOptions.hidden) closeMenu({ restoreFocus: true });
});

const deleteGoalSheet = document.querySelector('#sheet');
const deleteGoalName = document.querySelector('#delete-goal-name');
document.querySelector('#delete-goal').addEventListener('click', () => {
  deleteGoalName.textContent = goalTitle.textContent;
  deleteGoalSheet.showModal();
});
document.querySelector('#delete-cancel').addEventListener('click', () => {
  deleteGoalSheet.close('cancel');
});
document.querySelector('#delete-confirm').addEventListener('click', () => {
  deleteGoalSheet.close('confirmed');
  showToast('Demo：已确认，但不会真的删除目标');
});
deleteGoalSheet.addEventListener('close', () => {
  document.querySelector('#delete-goal').focus({ preventScroll: true });
});

document.querySelector('#new-goal').addEventListener('click', () => {
  mode = 'new';
  closeMenu();
  shell.classList.add('new-goal-shell');
  goalSwitch.hidden = true;
  goalConversation.hidden = true;
  newGoalEmpty.hidden = false;
});

document.querySelector('#back').addEventListener('click', () => {
  if (mode === 'new') {
    mode = 'goal';
    shell.classList.remove('new-goal-shell');
    goalSwitch.hidden = false;
    goalConversation.hidden = false;
    newGoalEmpty.hidden = true;
    selectGoal(currentGoal);
  } else {
    showToast('Demo：仅展示对话页入口');
  }
});

input.addEventListener('input', () => { send.disabled = !input.value.trim(); });
form.addEventListener('submit', event => {
  event.preventDefault();
  if (!input.value.trim()) return;
  showToast('Demo：不会发送消息');
});
