/* File Server Actions - Move, Share, Delete operations */

// Modal Management Functions
closeModal = function(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.classList.remove('visible');
        setTimeout(() => {
            modal.style.display = 'none';
        }, 200);
    }
};

openModal = function(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.style.display = 'flex';
        // Trigger reflow
        modal.offsetHeight;
        modal.classList.add('visible');
    }
};

// Close modal when clicking overlay
document.addEventListener('click', function(e) {
    if (e.target.classList.contains('modal-overlay')) {
        if (e.target.id === 'overwriteModal') {
            dismissOverwrite();
        } else {
            closeModal(e.target.id);
        }
    }
});

// ==================== OVERWRITE CONFIRMATION ====================
// The only prompt in the file browser that has to hand a *decision* back to its
// caller rather than just report something, so it resolves a promise instead of
// calling a fixed function. Shared by copy/move, rename and the inline uploader;
// before this each of them asked with a native confirm().
let overwriteConfirmResolve = null;

settleOverwriteConfirm = function(choice) {
    const resolve = overwriteConfirmResolve;
    overwriteConfirmResolve = null;
    if (resolve) resolve(choice);
};

dismissOverwrite = function() {
    closeModal('overwriteModal');
    settleOverwriteConfirm('cancel');
};

// options: { title, message, names, confirmLabel } -> Promise<'overwrite'|'cancel'>
showOverwriteConfirm = function(options) {
    const opts = options || {};

    // Any prompt still open is a cancel: a stale callback must never be able to
    // fire an overwrite the user did not ask for. Not closed here -- we are
    // about to re-show the same modal, and closeModal's deferred display:none
    // would then land on top of it.
    settleOverwriteConfirm('cancel');

    const titleEl = document.getElementById('overwriteTitle');
    if (titleEl) titleEl.textContent = opts.title || 'Replace existing item?';

    const messageEl = document.getElementById('overwriteMessage');
    if (messageEl) messageEl.textContent = opts.message || '';

    const listEl = document.getElementById('overwriteList');
    if (listEl) {
        listEl.textContent = '';
        const names = opts.names || [];
        names.forEach(name => {
            const line = document.createElement('div');
            line.textContent = name;
            listEl.appendChild(line);
        });
        // Hidden when the message already names the item -- only the upload
        // batch has a list worth showing.
        listEl.style.display = names.length ? 'block' : 'none';
    }

    const promise = new Promise(resolve => { overwriteConfirmResolve = resolve; });

    // Rebind both buttons every time: the modal is reused, so last prompt's
    // listeners would otherwise stack up. Same idiom as showDeleteModal.
    const confirmBtn = document.getElementById('overwriteConfirmBtn');
    if (confirmBtn) {
        // Written before the clone, never read off the old node afterwards:
        // replacing innerHTML destroys the children the label lives in.
        confirmBtn.innerHTML = '<i class="ti ti-alert-triangle"></i> ';
        const label = document.createElement('span');
        label.id = 'overwriteConfirmLabel';
        label.textContent = opts.confirmLabel || 'Overwrite';
        confirmBtn.appendChild(label);

        const freshConfirm = confirmBtn.cloneNode(true);
        confirmBtn.parentNode.replaceChild(freshConfirm, confirmBtn);
        freshConfirm.addEventListener('click', () => {
            closeModal('overwriteModal');
            settleOverwriteConfirm('overwrite');
        });
    }

    const cancelBtn = document.getElementById('overwriteCancelBtn');
    if (cancelBtn) {
        const freshCancel = cancelBtn.cloneNode(true);
        cancelBtn.parentNode.replaceChild(freshCancel, cancelBtn);
        freshCancel.addEventListener('click', () => dismissOverwrite());
    }

    openModal('overwriteModal');
    return promise;
};

// ==================== COPY / MOVE OPERATIONS ====================
let currentCopyFilePath = '';
// Held across one request so a double-clicked Confirm cannot issue two PUTs --
// the same guard confirmNewFolder carries. Released as soon as the response
// lands, because the overwrite retry is a fresh call that has to get past it.
let copyMoveInFlight = false;

showCopyMoveModal = function(itemName) {
    const item = fileData.files.find(f => f.name === itemName);
    if (!item) return;

    currentCopyFilePath = item.path;
    copyMoveInFlight = false;

    // Get current bucket for defaults
    const bucket = getBucketFromUrl();

    // Set source path (just the item path, no prefix/bucket)
    const sourceEl = document.getElementById('copySourcePath');
    if (sourceEl) {
        sourceEl.textContent = decodeURIComponent(item.path);
    }

    // Show all buckets, default to same bucket as source
    const destGroup = document.getElementById('copyDestSelect');
    if (destGroup) {
        const radios = destGroup.querySelectorAll('input[name="copyDest"]');
        radios.forEach(radio => {
            radio.parentElement.style.display = '';
            radio.checked = radio.value === bucket;
        });
    }

    // Pre-fill path within bucket with source path
    const destPathInput = document.getElementById('copyDestPath');
    if (destPathInput) {
        destPathInput.value = item.path;
    }

    // Reset move checkbox
    const moveCheckbox = document.getElementById('copyAsMove');
    if (moveCheckbox) {
        moveCheckbox.checked = false;
    }

    openModal('copyMoveModal');

    // Run the same-path check after modal is visible
    updateCopyMoveConfirm();
};

updateCopyMoveConfirm = function() {
    const destRadio = document.querySelector('input[name="copyDest"]:checked');
    const destPathInput = document.getElementById('copyDestPath');
    const confirmBtn = document.querySelector('#copyMoveModal .btn-primary');
    if (!confirmBtn) return;

    const currentBucket = getBucketFromUrl();
    const destBucket = destRadio ? destRadio.value : '';
    const destRelPath = destPathInput
        ? '/' + destPathInput.value.trim().replace(/^\/+/, '').replace(/\/+$/, '')
        : '/';

    if (currentBucket === destBucket && currentCopyFilePath === destRelPath) {
        confirmBtn.disabled = true;
    } else {
        confirmBtn.disabled = false;
    }
};

confirmCopyMove = function(force) {
    const destGroup = document.getElementById('copyDestSelect');
    const moveCheckbox = document.getElementById('copyAsMove');

    if (!destGroup || !currentCopyFilePath) return;

    const selectedRadio = destGroup.querySelector('input[name="copyDest"]:checked');
    if (!selectedRadio) return;
    const destination = selectedRadio.value;
    const isMove = moveCheckbox ? moveCheckbox.checked : false;

    // Get current bucket from URL
    const currentBucket = getBucketFromUrl();

    // Construct full source path: /prefix/bucket/item.path
    const fullSourcePath = urlPrefix + currentBucket + currentCopyFilePath;

    // Get destination path from bucket radio + path input (treated as full path)
    const destPathInput = document.getElementById('copyDestPath');
    const destRelPath = destPathInput
        ? '/' + destPathInput.value.trim().replace(/^\/+/, '').replace(/\/+$/, '')
        : '/';
    const destPath = urlPrefix + destination + destRelPath;

    const action = isMove ? 'move' : 'copy';
    const actionText = isMove ? 'Moving' : 'Copying';

    let body = `dest=${encodeURIComponent(destPath)}&action=${action}`;
    if (force) body += '&force=true';

    if (copyMoveInFlight) return;
    copyMoveInFlight = true;

    const confirmBtn = document.querySelector('#copyMoveModal .btn-primary');
    if (confirmBtn) confirmBtn.disabled = true;

    // Only the confirmed attempt announces itself. The first attempt is a probe
    // as often as not, and a "Copying..." toast left standing behind the
    // overwrite prompt reads as if the copy had already started.
    if (force) {
        showToast(`${actionText} ${decodeURIComponent(currentCopyFilePath)}...`, 'info');
    }

    fetch(encodeURI(fullSourcePath), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body
    })
    .then(response => {
        if (response.status === 409) {
            // Not returned into the chain below: the request is over, and the
            // retry has to be a fresh call that gets past the in-flight guard.
            response.json()
                .then(data => {
                    const itemName = decodeURIComponent(destRelPath.split('/').pop());
                    // The type alone does not say what will happen, so the
                    // wording is keyed to the action too: copy and move onto an
                    // existing folder merge into it (files.lua), they never
                    // replace one.
                    const isFolder = data.type === 'directory';
                    return showOverwriteConfirm({
                        title: isFolder ? 'Replace existing folder?' : 'Replace existing file?',
                        message: isFolder
                            ? 'A folder named "' + itemName + '" already exists at the destination. Continuing will merge the two folders; files with the same name will be replaced.'
                            : 'A file named "' + itemName + '" already exists at the destination. Overwriting will replace its contents.',
                        confirmLabel: 'Overwrite'
                    }).then(choice => {
                        if (choice === 'overwrite') confirmCopyMove(true);
                    });
                })
                .catch(error => {
                    showToast(`Failed to ${action} folder/file: ${error.message}`, 'error');
                });
            return;
        }
        if (response.ok) {
            showToast(`${isMove ? 'Moved' : 'Copied'} successfully`, 'success');
            closeModal('copyMoveModal');
            setTimeout(() => window.location.reload(), 1500);
        } else {
            return response.text().then(text => {
                let errorMsg = `HTTP error! status: ${response.status}`;
                if (response.status === 403) {
                    errorMsg = `Write permission required to ${action} folder/file`;
                }
                throw new Error(errorMsg);
            });
        }
    })
    .catch(error => {
        showToast(`Failed to ${action} folder/file: ${error.message}`, 'error');
    })
    .finally(() => {
        copyMoveInFlight = false;
        if (confirmBtn) confirmBtn.disabled = false;
    });
};

// ==================== DELETE OPERATIONS ====================
let currentDeleteFilePath = '';

showDeleteModal = function(itemName) {
    const item = fileData.files.find(f => f.name === itemName);
    if (!item) return;
    
    // Get current bucket and construct full file path
    const bucket = getBucketFromUrl();
    currentDeleteFilePath = urlPrefix + bucket + item.path;
    
    // Set file path in modal message
    const messageEl = document.getElementById('deleteModalMessage');
    if (messageEl) {
        try {
            messageEl.textContent = decodeURIComponent(currentDeleteFilePath);
        } catch (e) {
            messageEl.textContent = currentDeleteFilePath;
        }
    }
    
    openModal('deleteModal');
    
    // Set up "Cancel" button - remove existing listeners and add new one
    const cancelBtn = document.getElementById('deleteCancelBtn');
    if (cancelBtn) {
        const newCancelBtn = cancelBtn.cloneNode(true);
        cancelBtn.parentNode.replaceChild(newCancelBtn, cancelBtn);
        newCancelBtn.addEventListener('click', () => {
            closeModal('deleteModal');
        });
    }
    
    // Set up "Delete" button - remove existing listeners and add new one
    const confirmBtn = document.getElementById('deleteConfirmBtn');
    if (confirmBtn) {
        const newConfirmBtn = confirmBtn.cloneNode(true);
        confirmBtn.parentNode.replaceChild(newConfirmBtn, confirmBtn);
        newConfirmBtn.addEventListener('click', () => {
            closeModal('deleteModal');
            deleteFile(currentDeleteFilePath);
        });
    }
};

deleteFile = function(fullFilePath) {
    let displayPath;
    try {
        displayPath = decodeURIComponent(fullFilePath);
    } catch (e) {
        displayPath = fullFilePath;
    }
    
    showToast(`Deleting "${displayPath}"...`, 'info');
    
    fetch(encodeURI(fullFilePath), { method: 'DELETE' })
    .then(response => {
        if (!response.ok) {
            return response.text().then(text => {
                let errorMsg = `HTTP error! status: ${response.status}`;
                // For 403 errors, show a fixed friendly message
                if (response.status === 403) {
                    errorMsg = 'Write permission required to delete folder/file';
                }
                throw new Error(errorMsg);
            });
        }
        
        showToast(`"${displayPath}" deleted successfully`, 'success');
        // Reload page after a short delay to show the success message
        setTimeout(() => {
            window.location.reload();
        }, 1500);
    })
    .catch(error => {
        showToast(`Failed to delete folder/file: ${error.message}`, 'error');
    });
};

// ==================== SHARE OPERATIONS ====================
let currentShareFilePath = '';

showShareModal = function(itemName) {
    const item = fileData.files.find(f => f.name === itemName);
    if (!item) return;
    
    // Get current bucket and prefix for full path
    const bucket = getBucketFromUrl();
    
    // Construct full file path like old solution
    currentShareFilePath = urlPrefix + bucket + item.path;
    
    // Set file name/path display
    const fileNameEl = document.getElementById('shareFileName');
    if (fileNameEl) {
        try {
            fileNameEl.textContent = decodeURIComponent(currentShareFilePath);
        } catch (e) {
            fileNameEl.textContent = currentShareFilePath;
        }
    }
    
    // Clear links container
    const linksContainer = document.getElementById('shareLinksContainer');
    if (linksContainer) {
        linksContainer.innerHTML = '';
    }
    
    // Reset to create section
    showCreateShareSection();
    
    openModal('shareModal');
    
    // Set up "Cancel" button - remove existing listeners and add new one
    const cancelBtn = document.getElementById('shareCancelBtn');
    if (cancelBtn) {
        const newCancelBtn = cancelBtn.cloneNode(true);
        cancelBtn.parentNode.replaceChild(newCancelBtn, cancelBtn);
        newCancelBtn.addEventListener('click', () => {
            closeModal('shareModal');
        });
    }
    
    // Set up "Close" button - remove existing listeners and add new one
    const closeBtn = document.getElementById('shareCloseBtn');
    if (closeBtn) {
        const newCloseBtn = closeBtn.cloneNode(true);
        closeBtn.parentNode.replaceChild(newCloseBtn, closeBtn);
        newCloseBtn.addEventListener('click', () => {
            closeModal('shareModal');
        });
    }
    
    // Set up "Create Link" button - remove existing listeners and add new one
    const createBtn = document.getElementById('shareCreateBtn');
    if (createBtn) {
        const newCreateBtn = createBtn.cloneNode(true);
        createBtn.parentNode.replaceChild(newCreateBtn, createBtn);
        newCreateBtn.addEventListener('click', () => {
            createShareLink();
        });
    }
    
    // Set up "Create New Link" button - remove existing listeners and add new one
    const createNewBtn = document.getElementById('shareCreateNewBtn');
    if (createNewBtn) {
        const newCreateNewBtn = createNewBtn.cloneNode(true);
        createNewBtn.parentNode.replaceChild(newCreateNewBtn, createNewBtn);
        newCreateNewBtn.addEventListener('click', () => {
            showCreateShareSection();
        });
    }
    
    // Load existing share links (this will show/hide sections based on results)
    loadShareLinks(currentShareFilePath);
};

showCreateShareSection = function() {
    const createSection = document.getElementById('shareCreateSection');
    const listSection = document.getElementById('shareListSection');
    if (createSection) createSection.style.display = 'block';
    if (listSection) listSection.style.display = 'none';
};

showListShareSection = function() {
    const createSection = document.getElementById('shareCreateSection');
    const listSection = document.getElementById('shareListSection');
    if (createSection) createSection.style.display = 'none';
    if (listSection) listSection.style.display = 'block';
};

// Convert a value + unit pair to minutes. Shared by create, edit and the
// server-side cap of 525600 minutes (1 year).
expireToMinutes = function(value, unit) {
    if (unit === 'days') {
        return value * 24 * 60; // 1 day = 1440 minutes
    }
    return value;
};

validateExpireMinutes = function(expireMinutes) {
    if (isNaN(expireMinutes) || expireMinutes < 1) {
        showToast('Please enter a valid expiration time', 'error');
        return false;
    }
    const maxExpMinutes = 525600;
    if (expireMinutes > maxExpMinutes) {
        showToast('Expiration time cannot exceed 1 year (525600 minutes)', 'error');
        return false;
    }
    return true;
};

createShareLink = function() {
    if (!currentShareFilePath) return;

    let displayPath;
    try {
        displayPath = decodeURIComponent(currentShareFilePath);
    } catch (e) {
        displayPath = currentShareFilePath;
    }

    const expireValue = parseInt(document.getElementById('shareExpireValue').value);
    const expireUnit = document.getElementById('shareExpireUnit').value;

    if (isNaN(expireValue) || expireValue < 1) {
        showToast('Please enter a valid expiration time', 'error');
        return;
    }

    const expireMinutes = expireToMinutes(expireValue, expireUnit);
    if (!validateExpireMinutes(expireMinutes)) {
        return;
    }

    showToast(`Creating share link for "${displayPath}"...`, 'info');
    
    fetch('<URL_PREFIX>fileserver/gen-share-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            path: currentShareFilePath,
            exp: expireMinutes
        })
    })
    .then(response => {
        if (!response.ok) {
            return response.text().then(text => {
                let errorMsg = `HTTP error! status: ${response.status}`;
                // For 403 errors, show a fixed friendly message
                if (response.status === 403) {
                    errorMsg = 'Write permission required to create share links';
                }
                throw new Error(errorMsg);
            });
        }
        return response.json();
    })
    .then(data => {
        if (data.token) {
            // Auto-copy the share link to clipboard
            const shareLink = `${window.location.origin}<URL_PREFIX>share/${data.token}`;
            navigator.clipboard.writeText(shareLink).then(() => {
                showToast('Share link created and copied to clipboard', 'success');
            }).catch(() => {
                showToast('Share link created successfully (copy failed)', 'warning');
            });
            loadShareLinks(currentShareFilePath);
        }
    })
    .catch(error => {
        showToast(`Failed to create share link: ${error.message}`, 'error');
    });
};

loadShareLinks = function(fullFilePath) {
    let displayPath;
    try {
        displayPath = decodeURIComponent(fullFilePath);
    } catch (e) {
        displayPath = fullFilePath;
    }
    
    const createSection = document.getElementById('shareCreateSection');
    const listSection = document.getElementById('shareListSection');
    const container = document.getElementById('shareLinksContainer');
    
    if (!container) return;
    
    fetch(`<URL_PREFIX>fileserver/gen-share-token?path=${fullFilePath}`)
    .then(response => {
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        return response.json();
    })
    .then(data => {
        container.innerHTML = '';

        if (data.links && data.links.length > 0) {
            // Show all existing links
            data.links.forEach(link => {
                const expireDate = new Date(link.expires_at * 1000);
                const expireStr = expireDate.toLocaleString();

                const linkElement = document.createElement('div');
                linkElement.className = 'share-link-row';
                linkElement.dataset.token = link.token;
                linkElement.innerHTML = `
                    <div style="display: flex; align-items: center; gap: 8px; padding: 10px; border-bottom: 1px solid #eee;">
                        <div style="flex:1; min-width: 0;">
                            <div style="word-break: break-all; font-size: 12px; color: #666;">
                                ${urlPrefix}share/${link.token}
                            </div>
                            <div class="share-expires-text" style="font-size: 11px; color: #999; margin-top: 4px;">
                                Expires: ${expireStr}
                            </div>
                        </div>
                        <button class="share-editBtn" style="padding: 5px 10px; font-size: 12px; cursor: pointer; background: #2196F3; color: white; border: none; border-radius: 4px;">Edit</button>
                        <button class="share-copyBtn" style="padding: 5px 10px; font-size: 12px; cursor: pointer; background: #4CAF50; color: white; border: none; border-radius: 4px;">Copy</button>
                        <button class="share-deleteBtn" style="padding: 5px 10px; font-size: 12px; cursor: pointer; background: #f44336; color: white; border: none; border-radius: 4px;">Delete</button>
                    </div>
                    <div class="share-editPanel" style="display: none; padding: 10px; border-bottom: 1px solid #eee;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <input type="number" class="share-edit-value" min="1" style="flex: 1; padding: 4px 8px;" aria-label="New expiration time">
                            <select class="share-edit-unit" style="width: 100px; padding: 4px 8px;" aria-label="Expiration unit">
                                <option value="minutes">Minutes</option>
                                <option value="days">Days</option>
                            </select>
                            <button class="share-saveBtn" style="padding: 5px 10px; font-size: 12px; cursor: pointer; background: #2196F3; color: white; border: none; border-radius: 4px;">Save</button>
                            <button class="share-cancelEditBtn" style="padding: 5px 10px; font-size: 12px; cursor: pointer; background: #9E9E9E; color: white; border: none; border-radius: 4px;">Cancel</button>
                        </div>
                    </div>
                `;

                container.appendChild(linkElement);

                const editPanel = linkElement.querySelector('.share-editPanel');
                const editValueInput = linkElement.querySelector('.share-edit-value');
                const editUnitSelect = linkElement.querySelector('.share-edit-unit');

                // Pre-fill with the remaining time, rounded up to whole minutes.
                // This is what the user is about to override, and it makes an
                // accidental large change visible before saving.
                const remainingMinutes = Math.max(1, Math.ceil((link.expires_at * 1000 - Date.now()) / 60000));
                if (remainingMinutes % 1440 === 0) {
                    editValueInput.value = remainingMinutes / 1440;
                    editUnitSelect.value = 'days';
                } else {
                    editValueInput.value = remainingMinutes;
                    editUnitSelect.value = 'minutes';
                }

                // Add edit button event listener
                const editBtn = linkElement.querySelector('.share-editBtn');
                editBtn.addEventListener('click', () => {
                    editPanel.style.display = editPanel.style.display === 'none' ? 'block' : 'none';
                });

                // Add save button event listener
                const saveBtn = linkElement.querySelector('.share-saveBtn');
                saveBtn.addEventListener('click', () => {
                    updateShareLink(fullFilePath, link.token, editValueInput.value, editUnitSelect.value);
                });

                // Add cancel button event listener
                const cancelEditBtn = linkElement.querySelector('.share-cancelEditBtn');
                cancelEditBtn.addEventListener('click', () => {
                    editPanel.style.display = 'none';
                });

                // Add copy button event listener
                const copyBtn = linkElement.querySelector('.share-copyBtn');
                copyBtn.addEventListener('click', () => {
                    const shareLink = `${window.location.origin}<URL_PREFIX>share/${link.token}`;
                    navigator.clipboard.writeText(shareLink).then(() => {
                        showToast('Link copied to clipboard', 'success');
                    }).catch(() => {
                        showToast('Failed to copy link', 'error');
                    });
                });

                // Add delete button event listener
                const deleteBtn = linkElement.querySelector('.share-deleteBtn');
                deleteBtn.addEventListener('click', () => {
                    deleteShareLink(fullFilePath, link.token);
                });
            });

            // Show list section and hide create section
            listSection.style.display = 'block';
            createSection.style.display = 'none';
        } else {
            // Show create section and hide list section
            createSection.style.display = 'block';
            listSection.style.display = 'none';
        }
    })
    .catch(error => {
        container.innerHTML = `<div style="padding: 10px; color: #f44336;">Failed to load share links: ${error.message}</div>`;
        listSection.style.display = 'block';
        createSection.style.display = 'none';
    });
};

// Change an existing share link's expiration. Measured from now, same cap as
// creation (1 minute - 1 year).
updateShareLink = function(fullFilePath, token, value, unit) {
    const expireValue = parseInt(value, 10);
    if (isNaN(expireValue) || expireValue < 1) {
        showToast('Please enter a valid expiration time', 'error');
        return;
    }

    const expireMinutes = expireToMinutes(expireValue, unit);
    if (!validateExpireMinutes(expireMinutes)) {
        return;
    }

    showToast('Updating expiration time...', 'info');

    fetch('<URL_PREFIX>fileserver/gen-share-token', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token, exp: expireMinutes })
    })
    .then(response => {
        if (!response.ok) {
            return response.text().then(text => {
                let message = `HTTP error! status: ${response.status}`;
                try {
                    const parsed = JSON.parse(text);
                    if (parsed.message) message = parsed.message;
                } catch (e) {
                    // keep the generic status message
                }
                throw new Error(message);
            });
        }
        return response.json();
    })
    .then(data => {
        showToast(data.message || 'Expiration updated', 'success');
        loadShareLinks(fullFilePath);
    })
    .catch(error => {
        showToast(`Failed to update expiration: ${error.message}`, 'error');
    });
};

deleteShareLink = function(fullFilePath, token) {
    if (!confirm('Are you sure you want to delete this share link?')) {
        return;
    }
    
    let displayPath;
    try {
        displayPath = decodeURIComponent(fullFilePath);
    } catch (e) {
        displayPath = fullFilePath;
    }
    
    showToast('Deleting share link...', 'info');
    
    fetch('<URL_PREFIX>fileserver/gen-share-token', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token })
    })
    .then(response => {
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        return response.json();
    })
    .then(data => {
        if (data.message) {
            showToast(data.message, 'success');
            loadShareLinks(fullFilePath);
        }
    })
    .catch(error => {
        showToast(`Failed to delete share link: ${error.message}`, 'error');
    });
};

// Copy link by filename
function copyLinkByName(itemName) {
    const item = fileData.files.find(f => f.name === itemName);
    if (item) {
        const url = window.location.origin + encodeURI(getApiBase() + item.path);
        navigator.clipboard.writeText(url).then(() => {
            showToast('Link copied!', 'success');
        }).catch(() => {
            showToast('Failed to copy link', 'error');
        });
    }
    closeAllFileMenus();
}

// Download file by filename (force save dialog regardless of inline type)
function downloadFileByName(itemName) {
    const item = fileData.files.find(f => f.name === itemName);
    if (item) {
        const apiBase = getApiBase();
        // Add ?download=1 to force save dialog for inline types too
        window.location.href = encodeURI(apiBase + item.path) + '?download=1';
    }
    closeAllFileMenus();
}

// ==================== RENAME FUNCTIONS ====================
let currentRenameFilePath = '';
let renameInFlight = false;
let currentRenameOriginalName = '';

showRenameModal = function(itemName) {
    const item = fileData.files.find(f => f.name === itemName);
    if (!item) return;

    currentRenameFilePath = item.path;
    currentRenameOriginalName = item.name;
    renameInFlight = false;

    // Set current name in modal
    const currentNameEl = document.getElementById('renameCurrentName');
    if (currentNameEl) {
        currentNameEl.textContent = item.name;
    }

    // Set new name input with current name
    const newNameInput = document.getElementById('renameNewName');
    const confirmBtn = document.getElementById('renameConfirmBtn');

    const updateButtonState = () => {
        if (confirmBtn && newNameInput) {
            confirmBtn.disabled = newNameInput.value.trim() === currentRenameOriginalName;
        }
    };

    if (newNameInput) {
        newNameInput.value = item.name;
        newNameInput.oninput = updateButtonState;
        // Select the filename without extension for easy renaming
        const lastDot = item.name.lastIndexOf('.');
        if (lastDot > 0 && item.type !== 'directory') {
            setTimeout(() => {
                newNameInput.setSelectionRange(0, lastDot);
                newNameInput.focus();
                updateButtonState();
            }, 50);
        } else {
            setTimeout(() => {
                newNameInput.select();
                newNameInput.focus();
                updateButtonState();
            }, 50);
        }
    }

    // Initial state: button disabled since names match
    if (confirmBtn) confirmBtn.disabled = true;

    openModal('renameModal');
    closeAllFileMenus();
};

confirmRename = function(force) {
    const newNameInput = document.getElementById('renameNewName');
    if (!newNameInput || !currentRenameFilePath) return;

    const newName = newNameInput.value.trim();
    if (!newName) {
        showToast('Please enter a name', 'error');
        return;
    }

    // Get current bucket
    const bucket = getBucketFromUrl();

    // Construct source and destination paths
    const sourcePath = urlPrefix + bucket + currentRenameFilePath;
    const destPath = sourcePath.substring(0, sourcePath.lastIndexOf('/') + 1) + encodeURIComponent(newName);

    var body = `dest=${encodeURIComponent(destPath)}&action=rename`;
    if (force) body += '&force=true';

    if (renameInFlight) return;
    renameInFlight = true;

    const confirmBtn = document.getElementById('renameConfirmBtn');
    if (confirmBtn) confirmBtn.disabled = true;

    if (force) showToast('Renaming...', 'info');

    fetch(encodeURI(sourcePath), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body
    })
        .then(response => {
            if (response.status === 409) {
                // Not returned into the chain below, for the same reason as
                // confirmCopyMove: the retry must not be blocked by the guard.
                response.json()
                    .then(data => {
                        // Rename is the one action where a folder collision is
                        // not a merge: files.lua rm -rf's the destination first.
                        // Saying "merge" here would describe that as harmless.
                        const isFolder = data.type === 'directory';
                        return showOverwriteConfirm({
                            title: isFolder ? 'Replace existing folder?' : 'Replace existing file?',
                            message: isFolder
                                ? 'A folder named "' + newName + '" already exists. Renaming will replace it and permanently delete everything inside it.'
                                : 'A file named "' + newName + '" already exists. Renaming will replace it.',
                            confirmLabel: 'Overwrite'
                        }).then(choice => {
                            if (choice === 'overwrite') confirmRename(true);
                        });
                    })
                    .catch(error => {
                        showToast(`Failed to rename: ${error.message}`, 'error');
                    });
                return;
            }
            if (response.ok) {
                showToast('Renamed successfully', 'success');
                closeModal('renameModal');
                setTimeout(() => window.location.reload(), 1500);
            } else {
                return response.text().then(text => {
                    let errorMsg = `HTTP error! status: ${response.status}`;
                    if (response.status === 403) {
                        errorMsg = 'Write permission required to rename folder/file';
                    }
                    throw new Error(errorMsg);
                });
            }
        })
        .catch(error => {
            showToast(`Failed to rename: ${error.message}`, 'error');
        })
        .finally(() => {
            renameInFlight = false;
            if (confirmBtn) confirmBtn.disabled = false;
        });
};

// ==================== NEW FOLDER FUNCTIONS ====================
let newFolderInFlight = false;

setNewFolderError = function(message) {
    const errorEl = document.getElementById('newFolderError');
    const inputEl = document.getElementById('newFolderName');
    if (errorEl) {
        errorEl.textContent = message;
        errorEl.classList.add('visible');
    }
    if (inputEl) inputEl.classList.add('invalid');
};

clearNewFolderError = function() {
    const errorEl = document.getElementById('newFolderError');
    const inputEl = document.getElementById('newFolderName');
    if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.remove('visible');
    }
    if (inputEl) inputEl.classList.remove('invalid');
};

// Mirrors the backend rules in lua/files.lua validate_name. The server enforces
// them independently; this just avoids a round trip for the obvious cases.
validateFolderName = function(name) {
    if (name === '') return 'Please enter a folder name';
    if (name.indexOf('/') !== -1 || name.indexOf('\\') !== -1) return "Folder name cannot contain '/' or '\\'";
    if (name === '.' || name === '..') return 'Invalid folder name';
    if (name.charAt(0) === '.') return "Folder name cannot start with '.'";
    return null;
};

showNewFolderModal = function() {
    const inputEl = document.getElementById('newFolderName');
    const confirmBtn = document.getElementById('newFolderConfirmBtn');

    newFolderInFlight = false;
    clearNewFolderError();
    if (confirmBtn) confirmBtn.disabled = false;

    if (inputEl) {
        inputEl.value = '';
        inputEl.oninput = clearNewFolderError;
        inputEl.onkeydown = function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                confirmNewFolder();
            }
        };
        setTimeout(() => {
            inputEl.focus();
        }, 50);
    }

    openModal('newFolderModal');
    closeAllFileMenus();
};

confirmNewFolder = function() {
    const inputEl = document.getElementById('newFolderName');
    if (!inputEl || newFolderInFlight) return;

    const name = inputEl.value.trim();

    const validationError = validateFolderName(name);
    if (validationError) {
        setNewFolderError(validationError);
        inputEl.focus();
        return;
    }

    // Also catch a name that is already listed on this page. fileData holds only
    // the current page, so this is a fast path rather than the authority - the
    // server returns 409 for anything it misses.
    const listedFiles = (fileData && fileData.files) ? fileData.files : [];
    if (listedFiles.some(f => f.name === name)) {
        setNewFolderError('A file or folder named "' + name + '" already exists.');
        inputEl.focus();
        return;
    }

    // Build the URL from decoded values and encode once: window.location.pathname
    // is already percent-encoded, so encoding it again would break non-ASCII paths.
    let putUrl = getApiBase() + currentPath;
    if (!putUrl.endsWith('/')) putUrl += '/';

    newFolderInFlight = true;
    const confirmBtn = document.getElementById('newFolderConfirmBtn');
    if (confirmBtn) confirmBtn.disabled = true;

    fetch(encodeURI(putUrl), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'action=create&name=' + encodeURIComponent(name)
    })
        .then(response => {
            if (response.status === 409) {
                return response.json().catch(() => ({})).then(data => {
                    if (data && data.type === 'file') {
                        setNewFolderError('A file named "' + name + '" already exists.');
                    } else {
                        setNewFolderError('A folder named "' + name + '" already exists.');
                    }
                });
            }
            if (response.ok) {
                showToast('Folder created', 'success');
                closeModal('newFolderModal');
                setTimeout(() => window.location.reload(), 1500);
                return;
            }
            return response.text().then(() => {
                throw new Error(response.status === 403
                    ? 'Write permission required to create a folder'
                    : `HTTP error! status: ${response.status}`);
            });
        })
        .catch(error => {
            setNewFolderError('Failed to create folder: ' + error.message);
        })
        .finally(() => {
            newFolderInFlight = false;
            if (confirmBtn) confirmBtn.disabled = false;
        });
};