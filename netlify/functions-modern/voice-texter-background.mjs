import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/voice-texter-background.js';

export default withLambda(legacy.handler);
