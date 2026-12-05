import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

type CsvValue = string | number | null | undefined;

export async function shareCsv(fileName: string, rows: CsvValue[][], title: string) {
  if (!FileSystem.cacheDirectory) throw new Error('The device file cache is unavailable.');
  if (!await Sharing.isAvailableAsync()) throw new Error('File sharing is not available on this device.');

  const csv = rows.map((row) => row.map((value) => {
    const text = value == null ? '' : String(value);
    return `"${text.replace(/"/g, '""')}"`;
  }).join(',')).join('\n');
  const uri = `${FileSystem.cacheDirectory}${fileName}`;
  await FileSystem.writeAsStringAsync(uri, csv, { encoding: FileSystem.EncodingType.UTF8 });
  await Sharing.shareAsync(uri, { mimeType: 'text/csv', dialogTitle: title });
}
