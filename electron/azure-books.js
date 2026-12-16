const fs = require('fs');
const path = require('path');
const azure = require('./azure');

async function openLinkedSql({ link, booksPath, token, connectImpl }) {
  azure.assertLocalBooks(booksPath);
  const plan = azure.planSqlConnection(link);
  if (!plan.azure) throw new Error('Use an Azure SQL host such as name.database.windows.net.');
  const info = await azure.connectSql({
    host: plan.host,
    port: plan.port,
    database: plan.database,
    driver: plan.driver,
    token,
    connectImpl,
  });
  azure.assertLocalBooks(booksPath);
  return { plan, info, booksPath };
}

async function uploadBackupFile({ filePath, booksPath, account, container, token, fetchImpl }) {
  azure.assertLocalBooks(booksPath);
  const bytes = fs.readFileSync(filePath);
  if (bytes.subarray(0, 15).toString() !== 'SQLite format 3') {
    throw new Error('Azure backup expects the SQLite books file.');
  }
  const base = path.basename(filePath);
  const uploaded = await azure.uploadSqliteBlob({
    account,
    container,
    blobName: `versa/${base}`,
    bytes,
    token,
    fetchImpl,
  });
  azure.assertLocalBooks(booksPath);
  return uploaded;
}

async function downloadLatestBackup({ booksPath, account, container, token, fetchImpl }) {
  azure.assertLocalBooks(booksPath);
  const listed = await azure.listSqliteBlobs({ account, container, token, fetchImpl });
  if (!listed.latest) throw new Error('Azure Blob has no Versa books snapshot to restore.');
  const downloaded = await azure.downloadSqliteBlob({
    account,
    container,
    blobName: listed.latest,
    token,
    fetchImpl,
  });
  azure.assertLocalBooks(booksPath);
  return { blobName: listed.latest, bytes: downloaded.bytes, account: listed.account, container: listed.container };
}

module.exports = {
  openLinkedSql,
  uploadBackupFile,
  downloadLatestBackup,
};
