const fs = require('fs');
const path = require('path');
const Module = require('module');

const vendorRoot = path.join(__dirname, 'vendor');
const originalResolveFilename = Module._resolveFilename;

function resolveVendorRequest(request) {
  if (
    request !== 'call-bind-apply-helpers' &&
    !request.startsWith('call-bind-apply-helpers/')
  ) {
    return null;
  }

  const relative = request === 'call-bind-apply-helpers'
    ? path.join('call-bind-apply-helpers', 'index.js')
    : request.replace(/\//g, path.sep);

  const candidates = [
    path.join(vendorRoot, relative),
    path.join(vendorRoot, `${relative}.js`),
    path.join(vendorRoot, relative, 'index.js'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  return path.join(vendorRoot, relative);
}

Module._resolveFilename = function resolveWithVendor(request, parent, isMain, options) {
  const vendored = resolveVendorRequest(request);
  if (vendored) {
    return vendored;
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};
