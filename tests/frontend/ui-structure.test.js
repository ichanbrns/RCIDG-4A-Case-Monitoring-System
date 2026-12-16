const fs = require('fs');
const path = require('path');

describe('Frontend structure and RBAC hooks', () => {
  test('index.html includes permission hooks and global loader', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'index.html'), 'utf8');

    expect(html).toContain('data-permission="audit:read"');
    expect(html).toContain('data-permission="users:manage"');
    expect(html).toContain('data-permission="cases:write"');
    expect(html).toContain('id="globalLoader"');
  });
});
