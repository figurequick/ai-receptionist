import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/board-link.js';

export default withLambda(legacy.handler);
