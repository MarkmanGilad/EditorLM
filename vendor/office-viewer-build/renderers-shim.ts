import { chartEx } from '@silurus/ooxml/chart-ex';
import { regionMap } from '@silurus/ooxml/region-map';
import { threeD } from '@silurus/ooxml/three-d';
import { tiff } from '@silurus/ooxml/tiff';
export const fullRenderers = { chartEx, regionMap, threeD, tiff };
export const renderChartExChart = chartEx.render;
export const renderRegionMapChart = regionMap.render;
export const renderSimpleThreeDChart = threeD.render;
export const renderTiffToBitmap = tiff.render;
