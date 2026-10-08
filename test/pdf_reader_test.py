"""Read-only PDF recovery, original identities, and truthful failure categories."""
from io import BytesIO
from pathlib import Path
import hashlib
import importlib.util
import re
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
from pypdf import PdfWriter
from pypdf.errors import PdfReadError
import pdf_reader
from pdf_reader import read_pdf, PdfSourceError
from pdf_inventory import bounded_inventory_pdf
from pdf_source import inventory_pdf
from pdf_targeted_review_test import fixture


class PdfReaderTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = fixture(self.directory.name, b'BT /F1 12 Tf 40 100 Td (Known evidence) Tj ET')
        self.data = self.path.read_bytes()

    def test_native_tolerance_handles_bad_xref(self):
        for data in (self.data, re.sub(rb'startxref\s+\d+', b'startxref\n1', self.data)):
            with self.subTest(tail=data[-50:]):
                reader, diagnostics = read_pdf(data)
                self.assertEqual(len(reader.pages), 1)
                self.assertIn('Known evidence', reader.pages[0].extract_text())
                self.assertEqual(diagnostics['strategy'], 'native_tolerant')

    def test_missing_terminal_marker_is_recovered_but_truncated_content_is_not(self):
        reader, diagnostics = read_pdf(self.data.replace(b'%%EOF', b''))
        self.assertEqual(diagnostics['strategy'], 'eof_restored_strict')
        self.assertEqual(reader.pages[0].extract_text().strip(), 'Known evidence')
        for data in (self.data[:200], self.data.replace(b'%%EOF', b'').replace(b'/Count 1', b'/Count 2'),
                     re.sub(rb'startxref\s+\d+', b'startxref\n999999', self.data.replace(b'%%EOF', b''))):
            with self.assertRaisesRegex(PdfSourceError, 'pdf_invalid_structure'): read_pdf(data)

    def test_bounded_prefix_retry_validates_text_geometry_and_original_identity(self):
        native_open = pdf_reader._open
        for prefix in (b'\xef\xbb\xbf', b' \r\n', b'Content-length: 123\n\n',
                       b'HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nX-Download: yes\r\n\r\n'):
            with self.subTest(prefix=prefix):
                wrapped = prefix + self.data
                self.path.write_bytes(wrapped)
                def opening(data, strict):
                    # Native tolerance varies by PDF layout; force the failed
                    # first attempt to exercise the shared fallback contract.
                    if data == wrapped: raise PdfReadError('Cannot find Root object in pdf')
                    return native_open(data, strict)
                with patch.object(pdf_reader, '_open', side_effect=opening) as attempts:
                    reader, diagnostics = read_pdf(self.path)
                    self.assertEqual([call.kwargs['strict'] for call in attempts.call_args_list], [False, True])
                    self.assertEqual(reader.pages[0].extract_text().strip(), 'Known evidence')
                    self.assertEqual(list(reader.pages[0].mediabox), [0, 0, 600, 800])
                    self.assertEqual(diagnostics['prefixBytesRemoved'], len(prefix))
                    inventory = inventory_pdf(self.path)
                    self.assertEqual(inventory['sourceSha256'], hashlib.sha256(wrapped).hexdigest())
                    self.assertEqual(inventory['readDiagnostics'], diagnostics)
                self.assertEqual(self.path.read_bytes(), wrapped)

    def test_unknown_or_large_prefix_and_unrecoverable_structure_fail(self):
        for data in (b'<html>download error</html>' + self.data, b'\0garbage' + self.data,
                     b' ' * (pdf_reader.MAX_PREFIX_BYTES + 1) + self.data,
                     b'Content-Type: application/pdf\n\n%PDF-1.7\ntruncated'):
            with self.subTest(prefix=data[:25]):
                with patch.object(pdf_reader, '_open', side_effect=PdfReadError('bad structure')) as attempts:
                    with self.assertRaisesRegex(PdfSourceError, 'pdf_invalid_structure'):
                        read_pdf(data)
                    self.assertLessEqual(attempts.call_count, 2)
                    if b'truncated' not in data: self.assertEqual(attempts.call_count, 1)

    def test_native_success_does_not_strip_or_retry(self):
        with patch.object(pdf_reader, '_open', wraps=pdf_reader._open) as attempts:
            read_pdf(self.data)
            self.assertEqual(attempts.call_count, 1)

    def test_resource_and_io_failures_do_not_trigger_recovery(self):
        for error in (MemoryError(), OSError('read failed'), PdfSourceError('pdf_page_limit', 'too many pages')):
            with patch.object(pdf_reader, '_open', side_effect=error) as attempts:
                with self.assertRaises(type(error)): read_pdf(b'Content-Length: 10\n\n' + self.data)
                self.assertEqual(attempts.call_count, 1)
        with patch.object(pdf_reader, 'MAX_INPUT_BYTES', 10):
            with self.assertRaisesRegex(PdfSourceError, 'pdf_byte_limit'): read_pdf(self.path)

    def test_encryption_is_not_corruption_or_resource_exhaustion(self):
        writer = PdfWriter(); writer.add_blank_page(width=100, height=100); writer.encrypt('secret')
        stream = BytesIO(); writer.write(stream); writer.close()
        with self.assertRaisesRegex(PdfSourceError, 'pdf_encrypted'): read_pdf(stream.getvalue())
        self.path.write_bytes(stream.getvalue())
        with self.assertRaisesRegex(ValueError, 'pdf_encrypted') as error: bounded_inventory_pdf(self.path)
        self.assertNotIn('resource budget', str(error.exception))

    def test_worker_preserves_parse_error_without_claiming_resource_exhaustion(self):
        self.path.write_bytes(b'%PDF-1.7\ntruncated')
        with self.assertRaisesRegex(ValueError, 'pdf_invalid_structure') as error:
            bounded_inventory_pdf(self.path)
        self.assertNotIn('resource budget', str(error.exception))
        self.assertNotIn('pdf_inventory_resource_limit', str(error.exception))

    def test_extraction_and_supervised_inventory_share_reader(self):
        spec = importlib.util.spec_from_file_location('extract_for_reader_test',
            Path(pdf_reader.__file__).with_name('extract-source.py'))
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        original = b'Content-Length: 123\n\n' + self.data
        self.path.write_bytes(original)
        metadata = {}
        text, entries = module.extract_pdf(self.path, metadata)
        self.assertIn('Known evidence', text)
        self.assertEqual(entries[0]['sourceLocation'], 'page[1]')
        self.assertEqual(metadata['pdfInventory']['pageCount'], 1)
        self.assertEqual(metadata['pdfInventory']['sourceSha256'], hashlib.sha256(original).hexdigest())
        self.assertTrue(metadata['pdfInventory']['scanComplete'])
        self.assertEqual(self.path.read_bytes(), original)


if __name__ == '__main__': unittest.main()
