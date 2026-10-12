import {pipeline,env} from '@huggingface/transformers';
export const MODEL='Xenova/multilingual-e5-small';
export const REVISION='761b726dd34fb83930e26aab4e9ac3899aa1fa78';
env.cacheDir=process.env.POLYON_EMBED_MODEL_CACHE||'/app/models';
export async function loadModel(){return pipeline('feature-extraction',MODEL,{revision:REVISION,dtype:'q8',device:'cpu'});}
