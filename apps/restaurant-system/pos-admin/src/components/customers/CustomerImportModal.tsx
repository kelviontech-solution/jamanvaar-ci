import {beforeBulkChange} from '../backup/beforeChange';
import React, { useRef, useState } from 'react';
import { Modal, Button } from '@jamanvaar/ui';
import { previewCustomerCsv, applyCustomerCsv, CUSTOMER_CSV_SAMPLE, type CustomerCsvPreview, type CustomerCsvStrategy } from '@jamanvaar/business';
import { AuditRepository } from '@jamanvaar/database';
import { toCsvRow } from '@jamanvaar/utils';
import { getCurrentAdminName } from '../../currentAdminIdentity';
import { Upload, Download } from 'lucide-react';

interface CustomerImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: () => void;
  showToast: (msg: string) => void;
}

/**
 * Mirrors the menu CSV import's preview/apply split (MenuImportModals.tsx, menu_csv.ts): read
 * the file, validate and dedupe-check every row up front so a staff member sees exactly what
 * will happen, then apply only once they've chosen a duplicate strategy and confirmed.
 */
export const CustomerImportModal: React.FC<CustomerImportModalProps> = ({ isOpen, onClose, onImported, showToast }) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<CustomerCsvPreview | null>(null);
  const [fileError, setFileError] = useState('');
  const [strategy, setStrategy] = useState<CustomerCsvStrategy>('UPDATE_EXISTING');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');

  const reset = () => { setPreview(null); setFileError(''); setResult(''); setStrategy('UPDATE_EXISTING'); };
  const handleClose = () => { if (busy) return; reset(); onClose(); };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setFileError(''); setResult(''); setPreview(null);
    if (!file) return;
    if (!/\.csv$/i.test(file.name)) { setFileError('Choose a .csv file.'); return; }
    if (file.size > 2 * 1024 * 1024) { setFileError('CSV must be under 2MB.'); return; }
    try { setPreview(previewCustomerCsv(await file.text())); }
    catch (error) { setFileError(`Could not read CSV: ${(error as Error).message}`); }
  };

  const downloadTemplate = () => {
    const blob = new Blob([CUSTOMER_CSV_SAMPLE], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'jamanvaar-customer-import-template.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const downloadErrorReport = () => {
    if (!preview) return;
    const lines = [
      toCsvRow(['row', 'severity', 'message']),
      ...preview.errors.map((i) => toCsvRow([i.row, 'ERROR', i.message])),
      ...preview.warnings.map((i) => toCsvRow([i.row, 'WARNING', i.message]))
    ];
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'customer-csv-import-report.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const existingCount = preview ? preview.rows.filter((r) => r.existingPhone).length : 0;
  const newCount = preview ? preview.rows.length - existingCount : 0;

  const handleImport = async () => {
    if (!preview) return;
    setBusy(true);
    try {
        if(!await beforeBulkChange())return;
      const applied = applyCustomerCsv(preview, strategy);
      AuditRepository.log({
        action: 'CUSTOMER_CSV_IMPORTED',
        category: 'CUSTOMER',
        details: `${applied.customersCreated} created, ${applied.customersUpdated} updated, ${applied.customersSkipped} skipped; ${preview.errors.length} invalid row(s) omitted.`,
        username: getCurrentAdminName()
      });
      setResult(`${applied.customersCreated} created, ${applied.customersUpdated} updated, ${applied.customersSkipped} skipped.`);
      onImported();
      showToast(`Import complete: ${applied.customersCreated} created, ${applied.customersUpdated} updated.`);
    } catch (error) {
      setResult((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="Import Customers from CSV" maxWidth="2xl">
      <div className="space-y-4 py-1">
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileInputRef} type="file" accept=".csv,text/csv" onChange={handleFileSelected} style={{ display: 'none' }} />
          <button
            onClick={() => fileInputRef.current?.click()}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-jaman-navy hover:bg-jaman-darkBorder text-white text-xs font-bold flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Choose CSV File</span>
          </button>
          <button
            onClick={downloadTemplate}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-white border border-jaman-border hover:bg-jaman-cream text-jaman-navy text-xs font-bold flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5 text-emerald-600" />
            <span>Download Template</span>
          </button>
        </div>
        <p className="text-[11px] text-slate-500">
          Required columns: name, phone. Optional: email, address, tags (semicolon or comma separated), dob, anniversary, notes (YYYY-MM-DD dates).
          Loyalty points and WhatsApp/email marketing consent are never set by import — edit those per customer afterward.
        </p>

        {fileError && <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">{fileError}</p>}

        {preview && (
          <div className="space-y-3">
            <p className="text-xs font-bold text-jaman-navy">
              {preview.rowsDetected} row(s) detected · <span className="text-emerald-700">{preview.rows.length} valid</span>
              {newCount > 0 && <> · {newCount} new</>}
              {existingCount > 0 && <> · {existingCount} already exist</>}
              {preview.warnings.length > 0 && <> · <span className="text-amber-700">{preview.warnings.length} warning(s)</span></>}
              {preview.errors.length > 0 && <> · <span className="text-rose-700">{preview.errors.length} error(s)</span></>}
            </p>

            {existingCount > 0 && (
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
                <span>For {existingCount} guest(s) already on file:</span>
                <select
                  aria-label="Duplicate strategy"
                  value={strategy}
                  onChange={(e) => setStrategy(e.target.value as CustomerCsvStrategy)}
                  disabled={busy}
                  className="bg-white border border-jaman-border rounded-lg px-2 py-1.5 text-xs font-bold"
                >
                  <option value="UPDATE_EXISTING">Update their profile from the CSV</option>
                  <option value="SKIP_DUPLICATE">Skip — leave them untouched</option>
                </select>
              </label>
            )}

            {(preview.errors.length > 0 || preview.warnings.length > 0) && (
              <div className="max-h-32 overflow-y-auto space-y-1 bg-jaman-cream border border-jaman-border rounded-xl p-2">
                {preview.errors.map((issue, i) => <p key={`e${i}`} className="text-[11px] text-rose-700">Row {issue.row}: {issue.message}</p>)}
                {preview.warnings.map((issue, i) => <p key={`w${i}`} className="text-[11px] text-amber-700">Row {issue.row}: {issue.message}</p>)}
              </div>
            )}

            {preview.rows.length > 0 && (
              <div className="max-h-56 overflow-y-auto border border-jaman-border rounded-xl">
                <table className="w-full text-[11px]">
                  <thead className="bg-jaman-cream sticky top-0">
                    <tr>
                      {['Row', 'Name', 'Phone', 'Email', 'Tags', 'Status'].map((h) => <th key={h} className="text-left p-1.5 font-bold text-slate-600">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row) => (
                      <tr key={row.row} className="border-t border-slate-100">
                        <td className="p-1.5">{row.row}</td>
                        <td className="p-1.5 font-bold">{row.name}</td>
                        <td className="p-1.5 font-mono">{row.phone}</td>
                        <td className="p-1.5">{row.email || '—'}</td>
                        <td className="p-1.5">{row.tags.join(', ') || '—'}</td>
                        <td className="p-1.5">{row.existingPhone ? <span className="text-amber-700 font-bold">Existing</span> : <span className="text-emerald-700 font-bold">New</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {result && <p role="status" className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">{result}</p>}

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-200">
              {(preview.errors.length > 0 || preview.warnings.length > 0) && (
                <Button variant="outline" onClick={downloadErrorReport}>Download Issue Report</Button>
              )}
              <Button variant="ghost" disabled={busy} onClick={handleClose}>Close</Button>
              <Button variant="primary" disabled={busy || !preview.rows.length || !!result} onClick={handleImport}>
                {busy ? 'Importing…' : `Import ${preview.rows.length} Row(s)`}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
