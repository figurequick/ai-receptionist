import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/weekly-report.js';

export default withLambda(legacy.handler);
